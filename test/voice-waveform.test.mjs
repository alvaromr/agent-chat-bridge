// The voice note's amplitude preview (plugins/voice/waveform.ts): one byte per bin, base64, the loudest bin at 255,
// from the energy of each block of samples. Run with `pnpm test`.
import assert from "node:assert/strict";

import { test } from "vitest";

const { block, waveform } = await import("../plugins/voice/waveform.ts");

/** The bytes a base64 waveform decodes to. @param {string} base64 @returns {any} */
const bytes = base64 => [...atob(base64)].map(c => c.charCodeAt(0));

test("waveform: a block's energy is the sum of its squares and its length", () => {
    assert.deepEqual(block(new Float32Array([0.5, -0.5, 1])), { sumOfSquares: 1.5, frames: 3 });
    assert.deepEqual(block(new Float32Array(0)), { sumOfSquares: 0, frames: 0 });
});

test("waveform: at most 256 bins, scaled so the loudest is 255", () => {
    const blocks = Array.from({ length: 1000 }, (_, i) => block(new Float32Array(480).fill(i / 1000)));
    const decoded = bytes(waveform(blocks));
    assert.equal(decoded.length, 256);
    assert.equal(Math.max(...decoded), 255, "the loudest bin fills the range");
    assert.equal(decoded[0], 0, "the first, silent blocks are at zero");
    assert.ok(decoded.every((b, i) => i === 0 || b >= decoded[i - 1]), "a rising level rises");
});

test("waveform: each bin is the RMS of its blocks, weighted by their length", () => {
    // Two blocks per bin: a short loud one and a long quiet one make a bin quieter than two loud ones.
    const loud = block(new Float32Array(10).fill(1));
    const quiet = block(new Float32Array(90));
    const decoded = bytes(waveform([...Array(510).fill(loud), loud, quiet]));
    assert.equal(decoded.length, 256);
    assert.equal(decoded[0], 255);
    assert.equal(decoded[255], Math.round(Math.sqrt(10 / 100) * 255));
});

test("waveform: fewer blocks than bins gives one bin per block", () => {
    const decoded = bytes(waveform([0.1, 0.9, 0.3].map(v => block(new Float32Array([v, -v])))));
    assert.deepEqual(decoded, [Math.round((0.1 / 0.9) * 255), 255, Math.round((0.3 / 0.9) * 255)]);
});

test("waveform: silence, and empty blocks, are bins at zero", () => {
    assert.deepEqual(bytes(waveform(Array(300).fill(block(new Float32Array(480))))), Array(256).fill(0));
    assert.deepEqual(bytes(waveform([block(new Float32Array(0)), block(new Float32Array([0.5]))])), [0, 255]);
});

test("waveform: no blocks gives an empty waveform", () => {
    assert.equal(waveform([]), "");
});
