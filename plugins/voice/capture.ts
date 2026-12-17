// Records the microphone as an Ogg/Opus voice message, through the page's own audio APIs: Chromium resamples to the
// AudioContext's rate, a MediaStreamTrackProcessor hands the samples out without loading any script, and WebCodecs'
// AudioEncoder gives Opus packets (MediaRecorder here writes WebM, which Discord's voice messages don't take). The
// samples also feed the waveform. The audio stays in memory and is never written to disk (AGENTS.md, rule 5).
import { oggOpus, type OpusPacket } from "./ogg";
import { waveform } from "./waveform";

declare class MediaStreamTrackProcessor {
    constructor(init: { track: MediaStreamTrack; });
    readable: ReadableStream<AudioData>;
}

/** Opus runs at 48 kHz; the encoder and the Ogg stream both use it. */
const SAMPLE_RATE = 48_000;
/** A voice message's bitrate: enough for speech, small to upload. */
const BITRATE = 32_000;

export interface Recording {
    /** Ends the recording and gives the Ogg/Opus file, its length in seconds and its waveform. */
    stop(): Promise<{ ogg: Uint8Array; durationSecs: number; waveform: string; }>;
    /** Drops the recording and frees the microphone, with nothing to send. */
    cancel(): void;
}

/** Samples per 48 kHz sample, in seconds, to turn an encoded packet's duration (µs) into its granule step. */
const granuleOf = (durationMicros: number) => Math.round((durationMicros / 1e6) * SAMPLE_RATE);

/**
 * Opens the microphone and starts encoding. With `process` (the default) the browser cleans the voice up with echo
 * cancellation, noise suppression and gain control, as Discord's own voice messages do; off, it records raw. `onError`
 * fires if reading or encoding fails after it started.
 */
export async function startRecording(onError: (err: unknown) => void, process = true): Promise<Recording> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: process, noiseSuppression: process, autoGainControl: process } });
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 1;
    context.createMediaStreamSource(stream).connect(destination);
    const reader = new MediaStreamTrackProcessor({ track: destination.stream.getAudioTracks()[0]! }).readable.getReader();

    const packets: OpusPacket[] = [];
    const encoder = new AudioEncoder({
        output: chunk => {
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            packets.push({ data, sampleCount: granuleOf(chunk.duration ?? 0) });
        },
        error: onError
    });
    encoder.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: BITRATE });

    const chunks: Float32Array[] = [];
    let frames = 0;
    let stopped = false;
    const freeMicrophone = () => {
        reader.cancel().catch(onError);
        stream.getTracks().forEach(t => t.stop());
        context.close().catch(onError);
    };

    const pump = (async () => {
        while (!stopped) {
            const { value, done } = await reader.read();
            // Done once stop() cancels the reader; any frame already read is still encoded, then the loop sees `stopped`.
            if (done) return;
            const samples = new Float32Array(value.numberOfFrames);
            value.copyTo(samples, { planeIndex: 0, format: "f32-planar" });
            chunks.push(samples);
            frames += value.numberOfFrames;
            encoder.encode(value);
            value.close();
        }
    })().catch(onError);

    return {
        async stop() {
            stopped = true;
            freeMicrophone();
            await pump;
            await encoder.flush();
            encoder.close();
            const samples = new Float32Array(frames);
            let offset = 0;
            for (const chunk of chunks) {
                samples.set(chunk, offset);
                offset += chunk.length;
            }
            const serial = (Math.random() * 0xffff_ffff) >>> 0;
            return { ogg: oggOpus(packets, serial), durationSecs: frames / SAMPLE_RATE, waveform: waveform(samples) };
        },
        cancel() {
            if (stopped) return;
            stopped = true;
            freeMicrophone();
            encoder.close();
        }
    };
}
