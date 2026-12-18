// The CLI's socket (mod/src/compose.ts) as on Windows, a named pipe, on a fake Electron and a fake server: no folder is
// made, and nothing on disk is restricted or removed. A pipe disappears with the process that holds it, so one in use
// is always another Discord's. The rest of the socket is in test/socket.test.mjs. Run with `pnpm test`.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeEach, test, vi } from "vitest";

/** What the fake Electron and server were given, and which pipe another Discord holds. @type {any} */
const fake = vi.hoisted(() => ({ appData: "", listened: [], quit: null, servers: [], held: "", answers: true, dialogs: [], disk: [] }));
vi.mock("electron", () => ({
    app: { getPath: () => fake.appData, on: (event, listener) => void (event === "will-quit" && (fake.quit = listener)) },
    BrowserWindow: { getAllWindows: () => [] },
    dialog: { showMessageBox: async options => void fake.dialogs.push(options) },
    ipcMain: { on: () => { } }
}));
vi.mock("net", async () => {
    const { EventEmitter } = await import("node:events");
    const failure = code => Object.assign(new Error(code), { code });
    return {
        Socket: class { },
        createServer: () => {
            const server = Object.assign(new EventEmitter(), {
                listening: false,
                listen: path => {
                    fake.listened.push(path);
                    if (path === fake.held) return void queueMicrotask(() => server.emit("error", failure("EADDRINUSE")));
                    server.listening = true;
                    server.emit("listening");
                },
                close: () => void (server.listening = false)
            });
            fake.servers.push(server);
            return server;
        },
        // The other Discord answers, unless all its pipe's instances are busy.
        connect: () => {
            const probe = Object.assign(new EventEmitter(), { destroy: () => { } });
            queueMicrotask(() => (fake.answers ? probe.emit("connect") : probe.emit("error", failure("EBUSY"))));
            return probe;
        }
    };
});
vi.mock("os", async original => ({ ...(/** @type {any} */ (await original())), userInfo: () => ({ username: "ana" }) }));
/** Every change on disk the socket makes; a pipe needs none. */
vi.mock("fs", async original => {
    const fs = /** @type {any} */ (await original());
    const record = name => (...args) => void fake.disk.push([name, ...args]);
    return { ...fs, mkdirSync: record("mkdir"), rmSync: record("rm"), chmodSync: record("chmod") };
});

fake.appData = mkdtempSync(join(tmpdir(), "agent-chat-bridge-pipe-"));
const platform = Object.getOwnPropertyDescriptor(process, "platform");
Object.defineProperty(process, "platform", { value: "win32" });
afterAll(() => {
    Object.defineProperty(process, "platform", /** @type {PropertyDescriptor} */ (platform));
    rmSync(fake.appData, { recursive: true, force: true });
});

const PIPE = "\\\\.\\pipe\\agent-chat-bridge-ana-compose";
const { startComposeServer } = await import("../mod/src/compose.ts");

beforeEach(() => {
    vi.useRealTimers();
    fake.listened = [];
    fake.held = "";
    fake.answers = true;
});

test("socket: on Windows it listens on the user's named pipe, with no folder or file of its own", () => {
    startComposeServer();
    assert.deepEqual(fake.listened, [PIPE]);
    assert.equal(existsSync(join(fake.appData, "agent-chat-bridge")), false);
    fake.quit();
    assert.equal(fake.servers.at(-1).listening, false);
    assert.deepEqual(fake.disk, []);
});

// A second Discord.exe, started while one runs, loads mod/ and reaches "ready" before Discord quits it: its listen on
// the first one's pipe failed with EADDRINUSE, which Electron showed the user as a crash of the main process.
test.each([
    ["the other Discord answers on it", true],
    ["all of its pipe's instances are busy", false]
])("socket: on Windows a pipe another Discord holds is waited for, without a crash, when %s", async (_, answers) => {
    vi.useFakeTimers();
    const info = vi.spyOn(console, "log").mockImplementation(() => { });
    fake.held = PIPE;
    fake.answers = answers;
    assert.doesNotThrow(() => startComposeServer());
    const server = fake.servers.at(-1);
    await vi.advanceTimersByTimeAsync(2_000);
    assert.deepEqual(fake.listened, [PIPE, PIPE], "tried again after 2 s");
    assert.equal(server.listening, false);
    assert.equal(fake.dialogs.length, 0);

    fake.held = "";
    await vi.advanceTimersByTimeAsync(2_000);
    assert.equal(server.listening, true, "it serves the CLI once the other one lets the pipe go");
    fake.quit();
    assert.equal(server.listening, false);
    assert.deepEqual(fake.disk, []);
    info.mockRestore();
});
