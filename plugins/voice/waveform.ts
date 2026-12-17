// The amplitude preview Discord shows under a voice message: one byte per bin, each the bin's loudness from 0 to 255,
// base64-encoded (`waveform` in the attachment). Computed from the recorded samples. Pure: it sees only the samples.

/** Discord draws at most this many bins; a short note gets one bin per sample. */
const MAX_BINS = 256;

/** The base64 of the bytes, through the page's own btoa, a byte at a time so a long array can't overflow the call. */
function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

/** The loudness envelope of the mono samples as Discord's waveform: per-bin RMS, scaled so the loudest bin is 255. */
export function waveform(samples: Float32Array): string {
    if (!samples.length) return "";
    const bins = Math.min(MAX_BINS, samples.length);
    const levels = new Float32Array(bins);
    const per = samples.length / bins;
    for (let i = 0; i < bins; i++) {
        const start = Math.floor(i * per);
        const end = Math.max(start + 1, Math.floor((i + 1) * per));
        let sum = 0;
        for (let j = start; j < end; j++) sum += samples[j]! * samples[j]!;
        levels[i] = Math.sqrt(sum / (end - start));
    }
    const peak = Math.max(...levels);
    const bytes = new Uint8Array(bins);
    // Silence (no peak) leaves every bin at 0; otherwise each bin fills the 0–255 range against the loudest one.
    for (let i = 0; i < bins; i++) bytes[i] = peak > 0 ? Math.round((levels[i]! / peak) * 255) : 0;
    return toBase64(bytes);
}
