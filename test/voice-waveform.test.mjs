// The voice note's amplitude preview (plugins/voice/waveform.ts): one byte per bin, base64, the loudest bin at 255.
// Run with `pnpm test`.
import assert from "node:assert/strict";

import { test } from "vitest";

const { waveform } = await import("../plugins/voice/waveform.ts");

/** The bytes a base64 waveform decodes to. @param {string} base64 @returns {any} */
const bytes = base64 => [...atob(base64)].map(c => c.charCodeAt(0));

test("waveform: at most 256 bins, scaled so the loudest is 255", () => {
    const samples = new Float32Array(10_000);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 20) * (i / samples.length);
    const decoded = bytes(waveform(samples));
    assert.equal(decoded.length, 256);
    assert.equal(Math.max(...decoded), 255, "the loudest bin fills the range");
    assert.ok(decoded.every(b => b >= 0 && b <= 255));
});

test("waveform: fewer samples than bins gives one bin per sample", () => {
    const samples = new Float32Array([0.1, -0.9, 0.3, 0.9, -0.2]);
    const decoded = bytes(waveform(samples));
    assert.equal(decoded.length, 5);
    // The two loudest samples (0.9) reach 255; a quiet one is in between.
    assert.equal(Math.max(...decoded), 255);
    assert.ok(decoded[0] < 255 && decoded[0] > 0);
});

test("waveform: silence is every bin at zero", () => {
    assert.deepEqual(bytes(waveform(new Float32Array(500))), Array(256).fill(0));
});

test("waveform: no samples gives an empty waveform", () => {
    assert.equal(waveform(new Float32Array(0)), "");
});
