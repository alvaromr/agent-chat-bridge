// Keeping the classic Discord where its servers chose Phoenix: the launcher's settings (mod/src/launcherSettings.mts),
// the user's answer (mod/src/classicChoice.mts), what mod/ does with both inside Discord, on a fake Electron
// (mod/src/keepClassic.ts) and on Discord's page (mod/src/renderer/keepClassic.ts). What the patcher and the scheduled
// check do is in test/repatch.test.mjs. Run with `pnpm test`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, test, vi } from "vitest";

import { classicChoiceFile, readClassicChoice, writeClassicChoice } from "../mod/src/classicChoice.mts";
import { guardLauncherChoice, keepClassicOnQuit, keepsClassic, launcherFolder } from "../mod/src/keepClassic.ts";
import { startClassic, startsPhoenix } from "../mod/src/launcherSettings.mts";
import { canonicalize } from "../mod/src/renderer/regex.ts";
import { patches } from "../mod/src/renderer/webpack.ts";

const PHOENIX = 'distribution = "phoenix"\n';

let folder, choice, info, error;
beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "keep-classic-"));
    choice = classicChoiceFile(join(folder, "agent-chat-bridge"));
    info = vi.spyOn(console, "log").mockImplementation(() => { });
    error = vi.spyOn(console, "error").mockImplementation(() => { });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const SETTINGS = () => join(folder, "launcher_settings.toml");
const settings = (/** @type {string} */ text) => writeFileSync(SETTINGS(), text);

test("launcher settings: a launcher set to start Phoenix starts the classic app, with the rest of its settings as they were", () => {
    /** @type {[string, string][]} */
    const cases = [
        [PHOENIX, 'distribution = "app"\n'], ['distribution = "phoenix"', 'distribution = "app"'],
        ['# a comment\r\n  distribution="phoenix" # chosen\r\n[other]\r\nx = 1\r\n', '# a comment\r\n  distribution="app" # chosen\r\n[other]\r\nx = 1\r\n'],
        ['a = 1\ndistribution = "phoenix"\n[other]\ndistribution = "phoenix"\n', 'a = 1\ndistribution = "app"\n[other]\ndistribution = "phoenix"\n']
    ];
    for (const [before, after] of cases) {
        settings(before);
        assert.equal(startsPhoenix(folder), true, before);
        assert.equal(startClassic(folder), true, before);
        assert.equal(readFileSync(SETTINGS(), "utf8"), after);
        assert.equal(startsPhoenix(folder), false, after);
    }
    assert.deepEqual(readdirSync(folder), ["launcher_settings.toml"], "no temporary file stays");
});

test("launcher settings: one that starts the classic app already is left as it is", () => {
    assert.deepEqual([startsPhoenix(folder), startClassic(folder), existsSync(SETTINGS())], [false, false, false], "no settings");
    for (const text of ['distribution = "app"\n', '  [other]\ndistribution = "phoenix"\n', '# distribution = "phoenix"\n', 'x = "phoenix"\n', ""]) {
        settings(text);
        assert.deepEqual([startsPhoenix(folder), startClassic(folder)], [false, false], text);
        assert.equal(readFileSync(SETTINGS(), "utf8"), text);
    }
});

test("the user's answer: none before they give it, nor with anything else in its file; a file that can't be read is a failure", () => {
    assert.equal(readClassicChoice(choice), null);
    for (const answer of /** @type {const} */ (["yes", "no"])) {
        writeClassicChoice(choice, answer);
        assert.deepEqual([readClassicChoice(choice), keepsClassic(choice)], [answer, answer === "yes"]);
    }
    writeFileSync(choice, "yes\n");
    assert.equal(readClassicChoice(choice), "yes", "written by hand");
    writeFileSync(choice, "maybe");
    assert.equal(readClassicChoice(choice), null);
    rmSync(choice);
    mkdirSync(choice);
    assert.throws(() => readClassicChoice(choice), { code: "EISDIR" });
});

const SELECT = "DISCORD_APP_SELECT_LAUNCHER_DISTRIBUTION";
const SWITCH = "DISCORD_APP_BEGIN_DISTRIBUTION_SWITCH";

/** Discord's handlers, registered through the guard as its code does, and what reached them. */
function discord({ begin = "started" } = {}) {
    const handlers = new Map(), calls = /** @type {any[]} */ ([]);
    const ipc = { handle: (channel, handler) => void handlers.set(channel, handler) };
    guardLauncherChoice(ipc, choice);
    const answers = { [SELECT]: "selected", [SWITCH]: begin, DISCORD_OTHER: "started" };
    for (const [channel, answer] of Object.entries(answers)) {
        ipc.handle(channel, (...args) => {
            calls.push([channel, ...args]);
            return answer;
        });
    }
    return { calls, invoke: (channel, ...args) => handlers.get(channel)("event", ...args) };
}

test("inside Discord: with the user's yes, its servers' order to start Phoenix never reaches Discord's handler", async () => {
    const { calls, invoke } = discord();
    assert.equal(await invoke(SELECT, "phoenix"), "selected", "not asked yet: Discord does as it likes");
    writeClassicChoice(choice, "no");
    assert.equal(await invoke(SELECT, "phoenix"), "selected");
    writeClassicChoice(choice, "yes");
    calls.length = 0;
    assert.equal(await invoke(SELECT, "phoenix"), "unavailable", "the yes applies at once, as Discord answers where Phoenix can't be chosen");
    assert.deepEqual(calls, []);
    assert.deepEqual(info.mock.calls, [["[agent-chat-bridge] Discord asked for its launcher to start Phoenix: ignored, as the user keeps the classic app"]]);
    assert.equal(await invoke(SELECT, "app", "more"), "selected", "the classic app can still be chosen");
    assert.equal(await invoke("DISCORD_OTHER", "phoenix"), "started");
    assert.equal(readClassicChoice(choice), "yes", "only Discord's switch changes it");
    assert.deepEqual(calls, [[SELECT, "event", "app", "more"], ["DISCORD_OTHER", "event", "phoenix"]]);
});

test("inside Discord: its own switch button works, and is the user's newer word; one that doesn't get to start changes nothing", async () => {
    writeClassicChoice(choice, "yes");
    assert.equal(await discord({ begin: "failed" }).invoke(SWITCH, "phoenix"), "failed");
    assert.equal(readClassicChoice(choice), "yes");
    const { calls, invoke } = discord();
    assert.equal(await invoke(SWITCH, "phoenix"), "started");
    assert.deepEqual(calls, [[SWITCH, "event", "phoenix"]]);
    assert.equal(readClassicChoice(choice), "no");
});

/** What Discord does on quitting, with its launcher's settings in `at`. */
function quitDiscord(at = folder) {
    const listeners = /** @type {[string, () => void][]} */ ([]);
    keepClassicOnQuit({ on: (event, listener) => void listeners.push([event, listener]) }, at, choice);
    for (const [event, listener] of listeners) {
        assert.equal(event, "will-quit");
        listener();
    }
    return listeners.length;
}

test("inside Discord: on quitting, with the user's yes, its launcher starts the classic app next, whatever wrote its settings", () => {
    settings(PHOENIX);
    quitDiscord();
    writeClassicChoice(choice, "no");
    quitDiscord();
    assert.equal(startsPhoenix(folder), true, "never without the yes");
    writeClassicChoice(choice, "yes");
    quitDiscord();
    assert.equal(startsPhoenix(folder), false);
    quitDiscord();
    assert.deepEqual(info.mock.calls, [["[agent-chat-bridge] Discord's launcher was set to start Phoenix: it starts the classic app again"]], "said when it did it");
    assert.equal(quitDiscord(/** @type {any} */ (null)), 0, "a Discord without launcher has no such settings");
});

test("inside Discord: settings that can't be put right don't stop it from quitting, and the log says so", () => {
    writeClassicChoice(choice, "yes");
    mkdirSync(SETTINGS());
    quitDiscord();
    assert.equal(error.mock.calls[0]?.[0], "[agent-chat-bridge] Discord's launcher may start Phoenix: its settings couldn't be put right");
    assert.equal(error.mock.calls[0]?.[1].code, "EISDIR");
});

test("inside Discord: the launcher's folder is the one that holds the app-<version> folder Discord runs from", () => {
    const discordFolder = join(folder, "discord");
    assert.equal(launcherFolder(join(discordFolder, "app-0.0.428", "Discord.app", "Contents", "Resources", "_app.asar")), discordFolder);
    assert.equal(launcherFolder(join(discordFolder, "app-1.0.9", "resources", "_app.asar")), discordFolder);
    assert.equal(launcherFolder(join(folder, "Discord.app", "Contents", "Resources", "_app.asar")), null);
    assert.equal(launcherFolder(join(folder, "my-app-1", "app-x", "_app.asar")), null);
});

test("on Discord's page: with the user's yes, the experiment that forces Phoenix forces nothing, and the one that forces the classic app stays", async () => {
    await import("../mod/src/renderer/keepClassic.ts");
    const [patch] = patches;
    assert.ok(patch);
    assert.equal(patch.optional, true, "without it the plugins work, so it never stops a re-patch");
    // As Discord's code has it: variant 1 forces Phoenix, and 2 the classic app.
    const code = "({0:{forcedClient:null},1:{forcedClient:r.N.PHOENIX},2:{forcedClient:r.N.LEGACY}})";
    assert.equal(code.split(patch.find).length, 2, "found, and only where it forces Phoenix");
    const patched = code.replace(canonicalize(patch.match), /** @type {string} */ (patch.replace));
    for (const [keeps, forced] of [[true, null], [false, "phoenix"]]) {
        const window = { AgentChatBridgeNative: { keepsClassic: () => keeps } };
        const variants = new Function("window", "r", `return ${patched}`)(window, { N: { PHOENIX: "phoenix", LEGACY: "legacy" } });
        assert.deepEqual(variants, { 0: { forcedClient: null }, 1: { forcedClient: forced }, 2: { forcedClient: "legacy" } });
    }
});
