// Discord's HTTP cache, where `pnpm check-discord` reads the version the app last loaded (./code.mjs and ./css.mjs).
// Reads only the entries of the app page and its assets (https://discord.com/app and
// /assets/*.js or *.css), never the cached API answers, which hold private messages.
// It holds tens of thousands of entries, and macOS can take long to open each where it protects Discord's folder: the
// assets are opened by name, and the page is looked for once, among the newest.
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";

import { appDataDir } from "../../mod/src/platform.mts";
import { discordVersion as discordAppVersion } from "../discord-app.mjs";

const CACHE = join(appDataDir(process.platform, process.env, homedir()), "discord", "Cache", "Cache_Data");

// Chromium's simple cache: `<hash>_0` holds a 24-byte header, the key (the URL), the body, an end record, the HTTP
// headers, an optional SHA-256 of the key and a last end record. The hash is the key's SHA-1, its first 8 bytes read as
// a little-endian number.
const END_MAGIC = 0xf4fa6f45970d41d8n;
const HEADER_BYTES = 24, END_BYTES = 24;
const KEY_PREFIX = "1/0/https://discord.com";
const entryOf = (/** @type {string} */ key) =>
    `${createHash("sha1").update(key).digest().readBigUInt64LE(0).toString(16).padStart(16, "0")}_0`;

function cacheKey(file) {
    const head = Buffer.alloc(HEADER_BYTES + 300);
    const fd = openSync(join(CACHE, file), "r");
    readSync(fd, head, 0, head.length, 0);
    closeSync(fd);
    return head.subarray(HEADER_BYTES, HEADER_BYTES + Math.min(head.readUInt32LE(12), 300)).toString("latin1");
}

/** An entry's body, decoded, or null when the entry is incomplete. */
function cacheBody(file) {
    const b = readFileSync(join(CACHE, file));
    const end0 = b.length - END_BYTES;
    const flags = b.readUInt32LE(end0 + 8), headersSize = b.readUInt32LE(end0 + 16);
    const headersStart = end0 - (flags & 2 ? 32 : 0) - headersSize, end1 = headersStart - END_BYTES;
    if (b.readBigUInt64LE(end0) !== END_MAGIC || b.readBigUInt64LE(end1) !== END_MAGIC) return null;
    const body = b.subarray(HEADER_BYTES + b.readUInt32LE(12), end1);
    // Bodies sent with a compression dictionary ("dcb") are stored already decoded.
    const brotli = /content-encoding:\s*br\b/i.test(b.subarray(headersStart, headersStart + headersSize).toString("latin1"));
    return (brotli ? brotliDecompressSync(body) : body).toString();
}

/** When an entry was written, or 0 once a running Discord has dropped it. */
const writtenAt = (/** @type {string} */ file) => statSync(join(CACHE, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;

function findPage() {
    const entries = readdirSync(CACHE).filter(file => file.endsWith("_0"))
        .map(file => ({ file, time: writtenAt(file) })).filter(({ time }) => time).sort((a, b) => b.time - a.time);
    const page = entries.find(({ file }) => /^\/app\?_=\d+$/.test(cacheKey(file).replace(KEY_PREFIX, "")));
    return page ? cacheBody(page.file) : null;
}

/** @type {string | null | undefined} */
let page;
/** The newest cached app page, or null without a complete one. */
export function appPage() {
    if (page === undefined) page = findPage();
    return page;
}

/** The cached script or stylesheet `name` of the page, or null when it isn't cached whole. */
export function asset(/** @type {string} */ name) {
    const file = ["", "?cdt=1"].map(query => entryOf(`${KEY_PREFIX}/assets/${name}${query}`)).find(entry => existsSync(join(CACHE, entry)));
    return file ? cacheBody(file) : null;
}

/**
 * The Discord the checks run against: the app's version, and its web client's build and release channel, from the
 * newest cached app page. The web client updates without the app, so both name what was tested.
 */
export function discordVersion() {
    const app = discordAppVersion();
    const html = appPage() ?? "";
    const build = html.match(/"BUILD_NUMBER":"(\d+)"/)?.[1];
    const channel = html.match(/"RELEASE_CHANNEL":"(\w+)"/)?.[1];
    if (!app || !build || !channel) throw new Error("Discord's version isn't readable: open Discord once");
    return { app, build, channel };
}
