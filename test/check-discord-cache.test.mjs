// How `pnpm check-discord` reads Discord's HTTP cache (scripts/check-discord/cache.mjs), on a cache written here with
// Chromium's layout. Run with `pnpm test`.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";

import { afterEach, beforeEach, test, vi } from "vitest";

import { appDataDir } from "../mod/src/platform.mts";
import { stubAppFolders } from "./app-folders.mjs";

const fake = vi.hoisted(() => ({ home: "", opened: /** @type {string[]} */ ([]) }));
vi.mock("node:os", async original => ({ ...(/** @type {any} */ (await original())), homedir: () => fake.home }));
vi.mock("../scripts/discord-app.mjs", () => ({ discordVersion: () => "0.0.428" }));
vi.mock("node:fs", async original => {
    const fs = /** @type {any} */ (await original());
    return {
        ...fs,
        openSync: (path, flags) => {
            fake.opened.push(path);
            return fs.openSync(path, flags);
        }
    };
});

const END = Buffer.alloc(24);
END.writeBigUInt64LE(0xf4fa6f45970d41d8n);
/** Writes an entry as Chromium does, `age` seconds old; `whole` false leaves out its last record. Returns its file. */
function entry(path, body, { age = 0, brotli = false, whole = true } = {}) {
    const key = `1/0/https://discord.com${path}`;
    const header = Buffer.alloc(24);
    header.writeUInt32LE(key.length, 12);
    const headers = Buffer.from(brotli ? "content-encoding: br" : "content-type: text/plain");
    const end = Buffer.from(END);
    end.writeUInt32LE(headers.length, 16);
    const parts = [header, Buffer.from(key), brotli ? brotliCompressSync(body) : Buffer.from(body), END, headers, whole ? end : Buffer.alloc(24)];
    const name = createHash("sha1").update(key).digest().subarray(0, 8).reverse().toString("hex");
    const file = join(cache(), `${name}_0`);
    writeFileSync(file, Buffer.concat(parts));
    utimesSync(file, 2_000_000 - age, 2_000_000 - age);
    return file;
}
const cache = () => join(appDataDir(process.platform, process.env, fake.home), "discord", "Cache", "Cache_Data");
const read = () => import("../scripts/check-discord/cache.mjs");

beforeEach(() => {
    Object.assign(fake, { home: mkdtempSync(join(tmpdir(), "cache-")), opened: [] });
    stubAppFolders(fake.home);
    mkdirSync(cache(), { recursive: true });
    vi.resetModules();
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(fake.home, { recursive: true, force: true });
});

test("cache: the page is the newest one, found once without opening what is older, and says the version", async () => {
    const api = entry("/api/v9/channels/1/messages", "private");
    const page = entry("/app?_=2", '{"BUILD_NUMBER":"696846","RELEASE_CHANNEL":"stable"}', { age: 10, brotli: true });
    entry("/app?_=1", "old", { age: 20 });
    entry("/assets/a.js", "code", { age: 30 });
    const { appPage, discordVersion } = await read();
    assert.deepEqual(discordVersion(), { app: "0.0.428", build: "696846", channel: "stable" });
    assert.match(appPage() ?? "", /696846/);
    assert.deepEqual(fake.opened, [api, page], "only the keys of the entries up to the page");
});

test("cache: an asset is opened by its name, with or without Discord's query, and is null when it isn't there whole", async () => {
    entry("/assets/web.1a.js", "web", { brotli: true });
    entry("/assets/2b.css?cdt=1", "css");
    entry("/assets/cut.js", "cut", { whole: false });
    const { asset } = await read();
    assert.deepEqual(["web.1a.js", "2b.css", "cut.js", "none.js"].map(asset), ["web", "css", null, null]);
    assert.deepEqual(fake.opened, [], "no other entry is looked at");
});

test("cache: without a page, the version can't be told", async () => {
    entry("/assets/a.js", "code");
    const { appPage, discordVersion } = await read();
    assert.equal(appPage(), null);
    assert.throws(discordVersion, { message: "Discord's version isn't readable: open Discord once" });
});
