// Records the microphone as an Ogg/Opus voice message, through the page's own audio APIs: Chromium resamples to the
// AudioContext's rate, a MediaStreamTrackProcessor hands the samples out without loading any script, and WebCodecs'
// AudioEncoder gives Opus packets (MediaRecorder here writes WebM, which Discord's voice messages don't take). The
// samples also feed the waveform, as the energy of each block. The audio stays in memory and is never written to disk
// (AGENTS.md, rule 5).
import { oggOpus, type OpusPacket } from "./ogg";
import { type Block, block, waveform } from "./waveform";

declare class MediaStreamTrackProcessor {
    constructor(init: { track: MediaStreamTrack; });
    readable: ReadableStream<AudioData>;
}

/** Opus runs at 48 kHz; the encoder and the Ogg stream both use it. */
const SAMPLE_RATE = 48_000;
/** A voice message's bitrate: enough for speech, small to upload. */
const BITRATE = 32_000;
/** Each Opus packet's length, set on the encoder, in µs; a packet without its duration is taken to be this long. */
const FRAME_MICROS = 20_000;
/** The encoder's delay when it doesn't state it: libopus' lookahead at 48 kHz (2.5 ms + 4 ms), which Chromium's uses. */
const LIBOPUS_PRE_SKIP = 312;

export interface Recording {
    /** Ends the recording and gives the Ogg/Opus file, its length in seconds and its waveform. */
    stop(): Promise<{ ogg: Uint8Array; durationSecs: number; waveform: string; }>;
    /** Drops the recording and frees the microphone, with nothing to send. */
    cancel(): void;
}

/** 48 kHz samples in a packet of this many µs: its granule step. */
const granuleOf = (durationMicros: number) => Math.round((durationMicros / 1e6) * SAMPLE_RATE);

/** The pre-skip of the OpusHead the encoder hands out with its first packet, if it does (WebCodecs makes it optional). */
function preSkipOf(description: AllowSharedBufferSource | undefined): number | null {
    if (!description || description.byteLength < 12) return null;
    const bytes = ArrayBuffer.isView(description)
        ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
        : new Uint8Array(description);
    if (String.fromCharCode(...bytes.subarray(0, 8)) !== "OpusHead") return null;
    return bytes[10]! | (bytes[11]! << 8);
}

/**
 * Opens the microphone and starts encoding. With `process` (the default) the browser cleans the voice up with echo
 * cancellation, noise suppression and gain control; off, it records raw. `onError` fires if reading or encoding fails
 * after it started.
 */
export async function startRecording(onError: (err: unknown) => void, process = true): Promise<Recording> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: process, noiseSuppression: process, autoGainControl: process } });
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 1;
    context.createMediaStreamSource(stream).connect(destination);
    const reader = new MediaStreamTrackProcessor({ track: destination.stream.getAudioTracks()[0]! }).readable.getReader();

    const packets: OpusPacket[] = [];
    let preSkip = LIBOPUS_PRE_SKIP;
    const encoder = new AudioEncoder({
        output: (chunk, metadata) => {
            preSkip = preSkipOf(metadata?.decoderConfig?.description) ?? preSkip;
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            packets.push({ data, sampleCount: granuleOf(chunk.duration ?? FRAME_MICROS) });
        },
        error: onError
    });
    encoder.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: BITRATE, opus: { frameDuration: FRAME_MICROS } });

    const blocks: Block[] = [];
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
            blocks.push(block(samples));
            frames += value.numberOfFrames;
            // A frame read just as cancel() closed the encoder is dropped with the rest of the recording.
            if (encoder.state === "configured") encoder.encode(value);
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
            const serial = (Math.random() * 0xffff_ffff) >>> 0;
            return { ogg: oggOpus(packets, serial, preSkip), durationSecs: frames / SAMPLE_RATE, waveform: waveform(blocks) };
        },
        cancel() {
            if (stopped) return;
            stopped = true;
            freeMicrophone();
            encoder.close();
        }
    };
}
