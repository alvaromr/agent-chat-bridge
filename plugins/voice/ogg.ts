// Packs Opus packets into an Ogg container (RFC 7845, "Ogg Encapsulation for the Opus Audio Codec"): Discord accepts a
// voice message only as Ogg/Opus, and Chromium's MediaRecorder writes WebM, not Ogg, so the renderer gets raw Opus
// packets from WebCodecs (plugins/voice/capture.ts) and this builds the file. Pure: it sees only the packets it is given.

/** One Opus packet and how many 48 kHz samples it decodes to (its granule step). */
export interface OpusPacket {
    data: Uint8Array;
    sampleCount: number;
}

/** OpusHead and the Ogg stream: mono voice at 48 kHz, the rate every Opus stream runs at. */
const CHANNELS = 1;
const SAMPLE_RATE = 48_000;
/** Samples the decoder drops at the start (Opus' own encoder delay); every granule position includes them. */
const PRE_SKIP = 3840;

const OGG_S = [0x4f, 0x67, 0x67, 0x53]; // "OggS"
/** An Ogg page holds at most 255 lacing values. */
const MAX_SEGMENTS = 255;

/** The Ogg page CRC: polynomial 0x04c11db7, no reflection, initial and final value 0. */
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n << 24;
        for (let k = 0; k < 8; k++) c = (c & 0x8000_0000 ? (c << 1) ^ 0x04c1_1db7 : c << 1) >>> 0;
        table[n] = c;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let crc = 0;
    for (const byte of bytes) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]!) >>> 0;
    return crc >>> 0;
}

/** The lacing values of a packet: as many 255s as it needs, then the remainder (so a packet always ends under 255). */
function lacing(length: number): number[] {
    const segments: number[] = [];
    while (length >= 255) {
        segments.push(255);
        length -= 255;
    }
    segments.push(length);
    return segments;
}

/** One Ogg page: its 27-byte header, the segment table, the packets' bytes, and the CRC over all of it. */
function page(headerType: number, granule: number, serial: number, sequence: number, packets: Uint8Array[]): Uint8Array {
    const table = packets.flatMap(p => lacing(p.length));
    const bodyLength = packets.reduce((sum, p) => sum + p.length, 0);
    const bytes = new Uint8Array(27 + table.length + bodyLength);
    const view = new DataView(bytes.buffer);
    bytes.set(OGG_S, 0);
    bytes[5] = headerType;
    // 64-bit granule, low word then high word, both little-endian.
    view.setUint32(6, granule >>> 0, true);
    view.setUint32(10, Math.floor(granule / 2 ** 32), true);
    view.setUint32(14, serial >>> 0, true);
    view.setUint32(18, sequence >>> 0, true);
    bytes[26] = table.length;
    bytes.set(table, 27);
    let offset = 27 + table.length;
    for (const p of packets) {
        bytes.set(p, offset);
        offset += p.length;
    }
    view.setUint32(22, crc32(bytes), true);
    return bytes;
}

/** OpusHead, the identification header: the first packet, alone on the first (BOS) page. */
function opusHead(): Uint8Array {
    const bytes = new Uint8Array(19);
    const view = new DataView(bytes.buffer);
    bytes.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // "OpusHead"
    bytes[8] = 1; // version
    bytes[9] = CHANNELS;
    view.setUint16(10, PRE_SKIP, true);
    view.setUint32(12, SAMPLE_RATE, true);
    // Output gain (16) and channel mapping family (18) stay 0: no gain, one stream, mono.
    return bytes;
}

/** OpusTags, the comment header: the second packet, alone on the second page. An empty comment list, our own vendor. */
function opusTags(): Uint8Array {
    const vendor = new TextEncoder().encode("agent-chat-bridge");
    const bytes = new Uint8Array(8 + 4 + vendor.length + 4);
    const view = new DataView(bytes.buffer);
    bytes.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0); // "OpusTags"
    view.setUint32(8, vendor.length, true);
    bytes.set(vendor, 12);
    view.setUint32(12 + vendor.length, 0, true); // zero user comments
    return bytes;
}

/** Splits the audio packets into pages of at most 255 lacing values, carrying each page's end granule. */
function audioPages(packets: OpusPacket[]): { granule: number; packets: Uint8Array[]; }[] {
    const pages: { granule: number; packets: Uint8Array[]; }[] = [];
    let batch: Uint8Array[] = [];
    let segments = 0;
    let granule = 0;
    let pageGranule = 0;
    for (const packet of packets) {
        const need = lacing(packet.data.length).length;
        if (batch.length && segments + need > MAX_SEGMENTS) {
            pages.push({ granule: pageGranule, packets: batch });
            batch = [];
            segments = 0;
        }
        batch.push(packet.data);
        segments += need;
        granule += packet.sampleCount;
        pageGranule = granule;
    }
    // The last page (empty when there are no packets) carries the end-of-stream flag.
    pages.push({ granule: pageGranule, packets: batch });
    return pages;
}

/** Assembles the whole Ogg/Opus file from the Opus packets, headers first, the last audio page flagged end-of-stream. */
export function oggOpus(packets: OpusPacket[], serial: number): Uint8Array {
    const pages: Uint8Array[] = [];
    let sequence = 0;
    pages.push(page(0x02, 0, serial, sequence++, [opusHead()])); // 0x02: beginning of stream
    pages.push(page(0x00, 0, serial, sequence++, [opusTags()]));
    const audio = audioPages(packets);
    audio.forEach(({ granule, packets: body }, i) =>
        pages.push(page(i === audio.length - 1 ? 0x04 : 0x00, granule + PRE_SKIP, serial, sequence++, body)));

    const total = pages.reduce((sum, p) => sum + p.length, 0);
    const file = new Uint8Array(total);
    let offset = 0;
    for (const p of pages) {
        file.set(p, offset);
        offset += p.length;
    }
    return file;
}
