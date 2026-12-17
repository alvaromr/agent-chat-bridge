// The voice note's recorder (plugins/voice/capture.ts) on faked page audio and WebCodecs: the microphone's samples feed
// both the Opus encoder and the waveform, and stop() gives the Ogg/Opus file, its length and its waveform. Run with
// `pnpm test`.
import assert from "node:assert/strict";

import { beforeEach, test, vi } from "vitest";

const { startRecording } = await import("../plugins/voice/capture.ts");

/** The page's audio and encoder, faked: what was asked for, the frames read, and the Opus packets handed out. @type {any} */
let audio;
beforeEach(() => {
    audio = {
        constraints: null,
        rate: null,
        connected: null,
        channelCount: null,
        stopped: 0,
        closed: 0,
        cancelled: 0,
        flushed: 0,
        encClosed: 0,
        configured: null,
        frames: [],
        waiting: null,
        readError: null,
        encoded: []
    };
    const track = { stop: () => void audio.stopped++ };
    const destination = { channelCount: 2, stream: { getAudioTracks: () => [track] } };
    vi.stubGlobal("navigator", {
        mediaDevices: { getUserMedia: async constraints => (audio.constraints = constraints, { getTracks: () => [track] }) }
    });
    vi.stubGlobal("AudioContext", class {
        constructor({ sampleRate }) { audio.rate = sampleRate; }
        createMediaStreamDestination() { return (audio.destination = destination); }
        createMediaStreamSource(stream) { return { connect: to => void (audio.connected = [stream, to]) }; }
        close() { audio.closed++; return Promise.resolve(); }
    });
    let pending = null;
    vi.stubGlobal("MediaStreamTrackProcessor", class {
        constructor({ track: given }) {
            audio.track = given;
            this.readable = {
                getReader: () => ({
                    read: () => audio.readError ? Promise.reject(audio.readError)
                        : audio.frames.length ? Promise.resolve(audio.frames.shift())
                            : new Promise(resolve => void (audio.waiting = pending = resolve)),
                    // Cancelling resolves a pending read as done, as a real reader does.
                    cancel: () => (audio.cancelled++, pending?.({ value: undefined, done: true }), pending = null, Promise.resolve())
                })
            };
        }
    });
    vi.stubGlobal("AudioEncoder", class {
        constructor({ output, error }) { audio.output = output; audio.error = error; }
        configure(config) { audio.configured = config; }
        encode(data) {
            audio.encoded.push(data);
            audio.output({ byteLength: 3, duration: data.duration, copyTo: bytes => bytes.set([1, 2, 3]) });
        }
        flush() { audio.flushed++; return Promise.resolve(); }
        close() { audio.encClosed++; }
    });
});

/** A frame of the microphone with these samples, as an AudioData; `duration` in µs, left out to test the fallback. */
function frame(samples, duration = 20_000) {
    const data = { numberOfFrames: samples.length, duration, closed: false };
    return { value: Object.assign(data, { copyTo: target => target.set(samples), close: () => void (data.closed = true) }), done: false };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("capture: the microphone, mono at 48 kHz, with processing on, feeds an Opus encoder", async () => {
    await startRecording(() => { });
    assert.deepEqual(audio.constraints, { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    assert.equal(audio.rate, 48_000);
    assert.equal(audio.destination.channelCount, 1);
    assert.equal(audio.connected[1], audio.destination);
    assert.deepEqual(audio.configured, { codec: "opus", sampleRate: 48_000, numberOfChannels: 1, bitrate: 32_000 });
});

test("capture: processing can be turned off for raw audio", async () => {
    await startRecording(() => { }, false);
    assert.deepEqual(audio.constraints, { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
});

test("capture: each frame is encoded and released, and the stream's end stops the reading", async () => {
    const first = frame(new Float32Array(10).fill(0.5));
    audio.frames = [first, { value: undefined, done: true }, frame(new Float32Array(10))];
    await startRecording(() => { });
    await tick();
    assert.equal(audio.encoded.length, 1, "only the frame before the end is encoded");
    assert.equal(first.value.closed, true);
    assert.equal(audio.frames.length, 1, "nothing read after the end");
});

test("capture: stop frees the microphone, flushes the encoder and gives the Ogg file, its length and waveform", async () => {
    const noDuration = frame(new Float32Array(24_000).fill(0.2));
    /** @type {any} */ (noDuration.value).duration = undefined; // a packet without a duration still gets a granule step of 0
    audio.frames = [frame(new Float32Array(48_000).fill(0.4)), noDuration];
    const recording = await startRecording(() => { });
    await tick();
    const { ogg, durationSecs, waveform } = await recording.stop();
    assert.deepEqual([audio.cancelled, audio.stopped, audio.closed], [1, 1, 1], "reader, microphone and audio closed");
    assert.deepEqual([audio.flushed, audio.encClosed], [1, 1], "encoder flushed and closed");
    assert.deepEqual([...ogg.slice(0, 4)], [0x4f, 0x67, 0x67, 0x53], "an Ogg file (OggS)");
    assert.equal(durationSecs, 72_000 / 48_000);
    assert.equal(typeof waveform, "string");
    assert.ok(waveform.length > 0);
});

test("capture: cancel frees the microphone and the encoder once, with nothing to send", async () => {
    const recording = await startRecording(() => { });
    await tick();
    recording.cancel();
    recording.cancel();
    assert.deepEqual([audio.cancelled, audio.stopped, audio.closed, audio.encClosed], [1, 1, 1, 1]);
});

test("capture: a failure reading goes to the error callback; one opening the microphone rejects", async () => {
    const errors = [];
    audio.readError = new Error("read");
    await startRecording(e => errors.push(/** @type {any} */ (e).message));
    await tick();
    assert.deepEqual(errors, ["read"]);
    navigator.mediaDevices.getUserMedia = async () => {
        throw new Error("NotAllowedError");
    };
    await assert.rejects(startRecording(() => { }), { message: "NotAllowedError" });
});
