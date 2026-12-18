// The amplitude preview Discord shows under a voice message: one byte per bin, each the bin's loudness from 0 to 255,
// base64-encoded (`waveform` in the attachment). Computed from the energy of each block of samples the microphone gave,
// so a long recording keeps only two numbers per block, not its samples. Pure: it sees only the blocks.

/** The energy of one block of mono samples: the sum of their squares, and how many there were. */
export interface Block {
    sumOfSquares: number;
    frames: number;
}

/** Discord draws at most this many bins; a short note gets one bin per block. */
const MAX_BINS = 256;

/** The energy of a block of samples. */
export function block(samples: Float32Array): Block {
    let sumOfSquares = 0;
    for (const s of samples) sumOfSquares += s * s;
    return { sumOfSquares, frames: samples.length };
}

/** The base64 of the bytes, through the page's own btoa, a byte at a time so a long array can't overflow the call. */
function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

/** The loudness envelope as Discord's waveform: per-bin RMS over its blocks, scaled so the loudest bin is 255. */
export function waveform(blocks: Block[]): string {
    if (!blocks.length) return "";
    const bins = Math.min(MAX_BINS, blocks.length);
    const levels = new Float64Array(bins);
    const per = blocks.length / bins;
    for (let i = 0; i < bins; i++) {
        let sum = 0;
        let frames = 0;
        for (let j = Math.floor(i * per); j < Math.floor((i + 1) * per); j++) {
            sum += blocks[j]!.sumOfSquares;
            frames += blocks[j]!.frames;
        }
        levels[i] = frames ? Math.sqrt(sum / frames) : 0;
    }
    const peak = Math.max(...levels);
    const bytes = new Uint8Array(bins);
    // Silence (no peak) leaves every bin at 0; otherwise each bin fills the 0–255 range against the loudest one.
    for (let i = 0; i < bins; i++) bytes[i] = peak > 0 ? Math.round((levels[i]! / peak) * 255) : 0;
    return toBase64(bytes);
}
