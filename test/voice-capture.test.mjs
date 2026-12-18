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
        stopped: 0,
        closed: 0,
        cancelled: 0,
        flushed: 0,
        encClosed: 0,
        configured: null,
        frames: [],
        readError: null,
        encoded: [],
        /** The metadata the encoder hands out with each packet, in turn; none once they run out. */
        metadata: []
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
        state = "unconfigured";
        constructor({ output, error }) { audio.output = output; audio.error = error; audio.encoder = this; }
        configure(config) { audio.configured = config; this.state = "configured"; }
        encode(data) {
            audio.encoded.push(data);
            audio.output({ byteLength: 3, duration: data.duration, copyTo: bytes => bytes.set([1, 2, 3]) }, audio.metadata.shift());
        }
        flush() { audio.flushed++; return Promise.resolve(); }
        close() { audio.encClosed++; this.state = "closed"; }
    });
});

/** A frame of the microphone with these samples, as an AudioData; `duration` in µs. */
function frame(samples, duration = 20_000) {
    const data = { numberOfFrames: samples.length, duration, closed: false };
    return { value: Object.assign(data, { copyTo: target => target.set(samples), close: () => void (data.closed = true) }), done: false };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** An OpusHead with this pre-skip, as an encoder may hand it out in its first packet's metadata. */
function opusHead(preSkip) {
    const head = new Uint8Array(19);
    head.set([..."OpusHead"].map(c => c.charCodeAt(0)));
    head[8] = 1;
    head[9] = 1;
    new DataView(head.buffer).setUint16(10, preSkip, true);
    return head;
}
/** The pre-skip in the OpusHead of an Ogg file the recorder made: its first page's packet starts at byte 28. */
const preSkipIn = ogg => new DataView(ogg.buffer, ogg.byteOffset).getUint16(28 + 10, true);
/** The granule of the Ogg file's last page. */
function lastGranule(ogg) {
    let at = 0;
    let granule = 0;
    while (at < ogg.length) {
        const view = new DataView(ogg.buffer, ogg.byteOffset + at);
        granule = view.getUint32(6, true);
        const segments = ogg[at + 26];
        at += 27 + segments + [...ogg.slice(at + 27, at + 27 + segments)].reduce((a, b) => a + b, 0);
    }
    return granule;
}

test("capture: the microphone, mono at 48 kHz, with processing on, feeds an Opus encoder of 20 ms packets", async () => {
    await startRecording(() => { });
    assert.deepEqual(audio.constraints, { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    assert.equal(audio.rate, 48_000);
    assert.equal(audio.destination.channelCount, 1);
    assert.equal(audio.connected[1], audio.destination);
    assert.deepEqual(audio.configured, { codec: "opus", sampleRate: 48_000, numberOfChannels: 1, bitrate: 32_000, opus: { frameDuration: 20_000 } });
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
    audio.frames = [frame(new Float32Array(48_000).fill(0.4)), frame(new Float32Array(24_000).fill(0.2))];
    const recording = await startRecording(() => { });
    await tick();
    const { ogg, durationSecs, waveform } = await recording.stop();
    assert.deepEqual([audio.cancelled, audio.stopped, audio.closed], [1, 1, 1], "reader, microphone and audio closed");
    assert.deepEqual([audio.flushed, audio.encClosed], [1, 1], "encoder flushed and closed");
    assert.deepEqual([...ogg.slice(0, 4)], [0x4f, 0x67, 0x67, 0x53], "an Ogg file (OggS)");
    assert.equal(durationSecs, 72_000 / 48_000);
    assert.deepEqual([...atob(waveform)].map(c => c.charCodeAt(0)), [255, 128], "one bin per block, the louder at 255");
});

test("capture: without the encoder's header, the pre-skip is libopus' 312 and a packet without duration counts 20 ms", async () => {
    const noDuration = frame(new Float32Array(10));
    /** @type {any} */ (noDuration.value).duration = null;
    audio.frames = [frame(new Float32Array(10)), noDuration];
    audio.metadata = [{}, { decoderConfig: {} }];
    const recording = await startRecording(() => { });
    await tick();
    const { ogg } = await recording.stop();
    assert.equal(preSkipIn(ogg), 312);
    assert.equal(lastGranule(ogg), 960 + 960 + 312);
});

test("capture: the pre-skip of the encoder's OpusHead wins, as bytes or as a view", async () => {
    for (const description of [opusHead(3840).buffer, new DataView(new Uint8Array([9, ...opusHead(3840)]).buffer, 1)]) {
        audio.frames = [frame(new Float32Array(10))];
        audio.metadata = [{ decoderConfig: { description } }];
        const recording = await startRecording(() => { });
        await tick();
        assert.equal(preSkipIn((await recording.stop()).ogg), 3840);
    }
});

test("capture: a description that isn't an OpusHead leaves the pre-skip as it was", async () => {
    const notHead = new Uint8Array(19);
    audio.frames = [frame(new Float32Array(10)), frame(new Float32Array(10)), frame(new Float32Array(10))];
    audio.metadata = [{ decoderConfig: { description: opusHead(1000) } }, { decoderConfig: { description: notHead } }, { decoderConfig: { description: new Uint8Array(4) } }];
    const recording = await startRecording(() => { });
    await tick();
    assert.equal(preSkipIn((await recording.stop()).ogg), 1000);
});

test("capture: cancel frees the microphone and the encoder once, with nothing to send", async () => {
    const recording = await startRecording(() => { });
    await tick();
    recording.cancel();
    recording.cancel();
    assert.deepEqual([audio.cancelled, audio.stopped, audio.closed, audio.encClosed], [1, 1, 1, 1]);
});

test("capture: a frame read just as the recording is cancelled is released without encoding or an error", async () => {
    const errors = [];
    const recording = await startRecording(e => errors.push(e));
    await tick();
    // The encoder is closed by cancel() while the reader still holds a frame it read before.
    audio.encoder.state = "closed";
    const late = frame(new Float32Array(10));
    audio.waiting(late);
    recording.cancel();
    await tick();
    assert.equal(audio.encoded.length, 0);
    assert.equal(late.value.closed, true);
    assert.deepEqual(errors, []);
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
