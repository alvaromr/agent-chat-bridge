// The Ogg/Opus muxer (plugins/voice/ogg.ts): Discord takes a voice message only as Ogg/Opus, and this packs the raw
// Opus packets into one. The tests parse the bytes back into pages and packets. Run with `pnpm test`.
import assert from "node:assert/strict";

import { test } from "vitest";

const { oggOpus } = await import("../plugins/voice/ogg.ts");

/** The same Ogg page CRC the muxer uses, to check each page carries a valid one. */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n << 24;
    for (let k = 0; k < 8; k++) c = (c & 0x8000_0000 ? (c << 1) ^ 0x04c1_1db7 : c << 1) >>> 0;
    return c;
});
/** @param {Uint8Array} bytes */
const crc32 = bytes => {
    let crc = 0;
    for (const byte of bytes) crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ byte) & 0xff] ?? 0)) >>> 0;
    return crc >>> 0;
};

const ascii = (bytes, start, length) => String.fromCharCode(...bytes.slice(start, start + length));

/** Parses the file into its Ogg pages, each with its header fields, packets, and whether its CRC checks out.
 * @param {any} file @returns {any[]} */
function pages(file) {
    const out = [];
    for (let o = 0; o < file.length;) {
        assert.equal(ascii(file, o, 4), "OggS", `page at ${o}`);
        const view = new DataView(file.buffer, file.byteOffset + o);
        const headerType = file[o + 5];
        const granule = view.getUint32(10, true) * 2 ** 32 + view.getUint32(6, true);
        const serial = view.getUint32(14, true);
        const sequence = view.getUint32(18, true);
        const storedCrc = view.getUint32(22, true);
        const segments = [...file.slice(o + 27, o + 27 + file[o + 26])];
        const bodyStart = o + 27 + file[o + 26];
        const bodyEnd = bodyStart + segments.reduce((a, b) => a + b, 0);
        // Rebuild the packets from the lacing table: a value under 255 ends a packet.
        const packets = [];
        let packet = [];
        let at = bodyStart;
        for (const seg of segments) {
            packet.push(...file.slice(at, at + seg));
            at += seg;
            if (seg < 255) {
                packets.push(packet);
                packet = [];
            }
        }
        const check = file.slice(o, bodyEnd);
        new DataView(check.buffer, check.byteOffset).setUint32(22, 0, true);
        out.push({ headerType, granule, serial, sequence, packets, segments, crcOk: crc32(check) === storedCrc });
        o = bodyEnd;
    }
    return out;
}

/** The pre-skip the tests hand the muxer: libopus' lookahead at 48 kHz. */
const PRE_SKIP = 312;

test("ogg: the headers come first, then the audio, each page in order and with a valid CRC", () => {
    const parsed = pages(oggOpus([{ data: new Uint8Array([1, 2, 3]), sampleCount: 960 }, { data: new Uint8Array([4, 5]), sampleCount: 960 }], 7, PRE_SKIP));
    assert.equal(parsed.length, 3);
    assert.ok(parsed.every(p => p.crcOk), "every page's CRC");
    assert.deepEqual(parsed.map(p => p.serial), [7, 7, 7]);
    assert.deepEqual(parsed.map(p => p.sequence), [0, 1, 2]);
    assert.deepEqual(parsed.map(p => p.headerType), [0x02, 0x00, 0x04]); // BOS, normal, EOS

    const [head, tags, audio] = parsed;
    assert.equal(ascii(head.packets[0], 0, 8), "OpusHead");
    assert.equal(head.packets[0][8], 1, "version 1");
    assert.equal(head.packets[0][9], 1, "mono");
    const headView = new DataView(Uint8Array.from(head.packets[0]).buffer);
    assert.equal(headView.getUint16(10, true), PRE_SKIP, "the pre-skip it was given");
    assert.equal(headView.getUint32(12, true), 48_000);
    assert.deepEqual([...head.packets[0].slice(16)], [0, 0, 0], "no gain, mapping family 0");
    assert.equal(head.granule, 0);
    assert.equal(ascii(tags.packets[0], 0, 8), "OpusTags");
    const vendor = "agent-chat-bridge";
    const tagsView = new DataView(Uint8Array.from(tags.packets[0]).buffer);
    assert.equal(tagsView.getUint32(8, true), vendor.length);
    assert.equal(ascii(tags.packets[0], 12, vendor.length), vendor);
    assert.equal(tagsView.getUint32(12 + vendor.length, true), 0, "no user comments");
    assert.equal(tags.packets[0].length, 12 + vendor.length + 4);
    assert.equal(tags.granule, 0);
    assert.deepEqual(audio.packets, [[1, 2, 3], [4, 5]]);
    assert.equal(audio.granule, 960 + 960 + PRE_SKIP, "granule counts the samples plus the pre-skip");
});

test("ogg: another pre-skip, as an encoder may state, goes into the header and every granule", () => {
    const parsed = pages(oggOpus([{ data: new Uint8Array([1]), sampleCount: 480 }], 1, 3840));
    assert.equal(new DataView(Uint8Array.from(parsed[0].packets[0]).buffer).getUint16(10, true), 3840);
    assert.equal(parsed[2].granule, 480 + 3840);
});

test("ogg: a packet over 255 bytes is laced across segments, and one of exactly 255 ends with a 0", () => {
    const parsed = pages(oggOpus([{ data: new Uint8Array(300).fill(9), sampleCount: 960 }, { data: new Uint8Array(255), sampleCount: 960 }], 1, PRE_SKIP));
    const audio = parsed.at(-1);
    assert.deepEqual(audio.segments, [255, 45, 255, 0]);
    assert.deepEqual(audio.packets.map(p => p.length), [300, 255]);
});

test("ogg: audio splits into pages of at most 255 segments, each with the granule of its last packet", () => {
    const packets = Array.from({ length: 256 }, () => ({ data: new Uint8Array([1]), sampleCount: 960 }));
    const parsed = pages(oggOpus(packets, 1, PRE_SKIP));
    assert.equal(parsed.length, 4, "two header pages and two audio pages");
    assert.equal(parsed[2].packets.length, 255);
    assert.equal(parsed[2].headerType, 0x00, "the first audio page is not the end");
    assert.equal(parsed[2].granule, 255 * 960 + PRE_SKIP);
    assert.equal(parsed[3].packets.length, 1);
    assert.equal(parsed[3].headerType, 0x04, "the last audio page ends the stream");
    assert.equal(parsed[3].granule, 256 * 960 + PRE_SKIP);
    assert.ok(parsed.every(p => p.crcOk));
});

test("ogg: a granule past 32 bits is written in both words", () => {
    const parsed = pages(oggOpus([{ data: new Uint8Array([1]), sampleCount: 2 ** 32 }], 1, PRE_SKIP));
    assert.equal(parsed[2].granule, 2 ** 32 + PRE_SKIP);
});

test("ogg: no packets still gives the headers and an empty end-of-stream page", () => {
    const parsed = pages(oggOpus([], 5, PRE_SKIP));
    assert.equal(parsed.length, 3);
    assert.equal(parsed[2].headerType, 0x04);
    assert.deepEqual(parsed[2].packets, []);
    assert.equal(parsed[2].granule, PRE_SKIP);
});
