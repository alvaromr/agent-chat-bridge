// The CLI's own commands (scripts/install.mjs, through scripts/agent-chat-bridge.mjs): install and uninstall in the
// release's executable, and the steps that hand over to the patcher, the check and the re-patch, all faked. Run with
// `pnpm test`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, test, vi } from "vitest";

import { appDataDir } from "../mod/src/platform.mts";
import pkg from "../package.json" with { type: "json" };
import { claudeProcess } from "../plugins/shared/run.ts";
import { stubAppFolders } from "./app-folders.mjs";

/**
 * The machine: a temporary home, what ran, in order, whether Discord is patched, and for Dictation what uv's install
 * and the model's download answer, and whether the worker can run here.
 */
const fake = vi.hoisted(() => ({
    home: "",
    steps: /** @type {string[]} */ ([]),
    patched: true,
    sync: 0,
    download: /** @type {number | null} */ (0),
    canRun: true,
    /** Why Discord's folder can't be read, or null. */
    blocked: /** @type {string | null} */ (null),
    /** Whether what is handed to macOS's helper app goes well, or null where each process does its own work. */
    handed: /** @type {boolean | null} */ (null),
    /** Whether `repatch install` could schedule the check. */
    scheduled: true,
    /**
     * What `claude auth status --json` answers, and the environment it ran with.
     * @type {{ status: number | null, stdout: string, stderr?: string, error?: Error, args?: string[], env?: object, timeout?: number }}
     */
    auth: { status: 0, stdout: "" }
}));
vi.mock("../scripts/setup-dictation.mjs", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    return {
        setUpDictation: (uv, project, dev) => {
            fake.steps.push(`setUpDictation ${uv} ${project} ${dev}`);
            if (fake.canRun && !fake.sync) {
                mkdirSync(join(project, ".venv", "bin"), { recursive: true });
                writeFileSync(join(project, ".venv", "bin", "hf"), "");
            }
            return fake.sync;
        }
    };
});
vi.mock("node:child_process", () => ({
    spawnSync: (command, args, options) => {
        if (args[0] === "auth") {
            Object.assign(fake.auth, { args: [command, ...args], env: options.env, timeout: options.timeout });
            return fake.auth;
        }
        fake.steps.push([command, ...args, options.stdio].join(" "));
        return { status: fake.download };
    }
}));
vi.mock("node:os", async original => ({ ...(/** @type {any} */ (await original())), homedir: () => fake.home }));
vi.mock("../scripts/inject.mjs", () => ({ patch: command => void fake.steps.push(`patch ${command}`) }));
vi.mock("../scripts/repatch.mjs", () => ({
    main: async command => {
        fake.steps.push(`repatch ${command}`);
        return fake.scheduled;
    }
}));
vi.mock("../scripts/hand-over.mjs", () => ({
    handOver: step => {
        if (fake.handed !== null) fake.steps.push(`hand over ${step}`);
        return fake.handed;
    }
}));
vi.mock("../scripts/discord-app.mjs", () => ({ accessBlocked: () => fake.blocked, original: () => fake.patched ? join(fake.home, "_app.asar") : join(fake.home, "none") }));
// Each check runs as its module loads, as node:test runs a file's tests.
vi.mock("../scripts/check-discord/code.mjs", () => (fake.steps.push("check code"), {}));
vi.mock("../scripts/check-discord/css.mjs", () => (fake.steps.push("check css"), {}));

/** The release's executable, carrying the patch and the skill, and Dictation's worker and uv when it has Dictation. */
const asExecutable = (dictation = false) => vi.doMock("node:sea", () => {
    const files = {
        "mod/dist/main.js": "main",
        "skills/agent-chat-bridge/SKILL.md": "skill",
        ...dictation ? { "dictation/worker/worker.py": "worker", "tools/uv": "uv" } : {}
    };
    return {
        isSea: () => true,
        getAsset: (key, encoding) => key === "files.json" ? JSON.stringify(Object.keys(files)) : encoding ? files[key] : new TextEncoder().encode(files[key]).buffer
    };
});
const state = () => join(appDataDir(process.platform, process.env, fake.home), "agent-chat-bridge");
const skill = () => join(fake.home, ".claude", "skills", "agent-chat-bridge");
const cli = async (/** @type {string[]} */ argv) => (await import("../scripts/agent-chat-bridge.mjs")).main(argv);
/** Where the plugins run Claude Code, which the install checks; every test but those of a missing one has it. */
const claudeBin = () => claudeProcess(process.platform, process.env, fake.home, tmpdir()).bin;
const LOGGED_IN = '{\n  "loggedIn": true,\n  "authMethod": "claude.ai"\n}\n';

let out, err;
beforeEach(() => {
    Object.assign(fake, { home: mkdtempSync(join(tmpdir(), "install-")), steps: [], patched: true, sync: 0, download: 0, canRun: true, blocked: null, handed: null, scheduled: true });
    fake.auth = { status: 0, stdout: LOGGED_IN };
    stubAppFolders(fake.home);
    mkdirSync(dirname(claudeBin()), { recursive: true });
    writeFileSync(claudeBin(), "");
    writeFileSync(join(fake.home, "_app.asar"), "");
    out = vi.spyOn(console, "log").mockImplementation(() => { });
    err = vi.spyOn(console, "error").mockImplementation(() => { });
    process.exitCode = undefined;
});
afterEach(() => {
    vi.doUnmock("node:sea");
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(fake.home, { recursive: true, force: true });
    process.exitCode = undefined;
});

test("install: unpacks the files, puts the skill where Claude Code finds it, patches Discord and schedules the check", async () => {
    asExecutable();
    assert.ok(state().startsWith(fake.home), "the app's folder is the temporary home's on every system");
    mkdirSync(skill(), { recursive: true });
    writeFileSync(join(skill(), "old.md"), "");
    await cli(["install"]);
    assert.equal(readFileSync(join(state(), "mod", "dist", "main.js"), "utf8"), "main");
    assert.equal(readFileSync(join(skill(), "SKILL.md"), "utf8"), "skill");
    assert.equal(existsSync(join(skill(), "old.md")), false, "an older skill's files go");
    assert.deepEqual(fake.steps, ["patch install", "repatch install"]);
    assert.deepEqual(out.mock.calls, [[`agent-chat-bridge ${pkg.version} instalado. La skill de Claude Code está en ${skill()}. Abre Discord para usarlo.`]]);
});

test("install: a check it couldn't schedule leaves the patch, and repatch's word on what that costs, not that all is installed", async () => {
    asExecutable();
    fake.scheduled = false;
    await cli(["install"]);
    assert.deepEqual(fake.steps, ["patch install", "repatch install"]);
    assert.deepEqual(out.mock.calls, []);
});

test("install: asks Claude Code, as the plugins run it, whether it is logged in, before anything else", async () => {
    asExecutable();
    fake.auth.stdout = '{"loggedIn":true}';
    await cli(["install"]);
    const claude = claudeProcess(process.platform, process.env, fake.home, tmpdir());
    assert.deepEqual([fake.auth.args, fake.auth.env], [[claude.bin, "auth", "status", "--json"], claude.env]);
    assert.equal(process.exitCode, undefined);
});

test("install: without Claude Code, or logged out, it says how to fix it and installs nothing", async () => {
    asExecutable();
    const { system } = await import("../scripts/os/index.mjs");
    rmSync(claudeBin());
    await cli(["install"]);
    assert.deepEqual([fake.steps, process.exitCode, existsSync(state())], [[], 1, false]);
    assert.deepEqual(err.mock.calls.at(-1), [`Falta Claude Code en ${claudeBin()}: lo necesitan el Corrector, Autorespuesta `
        + `y la skill. Instálalo con su instalador nativo (${system.claudeInstall}), abre claude, entra con /login y repite `
        + "agent-chat-bridge install."]);
    writeFileSync(claudeBin(), "");
    const loggedOut = `Claude Code (${claudeBin()}) no tiene sesión iniciada`;
    const retry = ". Abre claude, entra con /login y repite agent-chat-bridge install.";
    /** @type {[typeof fake.auth, string][]} */
    const answers = [
        [{ status: 1, stdout: '{"loggedIn": false}', stderr: "" }, `${loggedOut}${retry}`],
        [{ status: 0, stdout: '{"loggedIn": false}', stderr: "" }, `${loggedOut}${retry}`],
        [{ status: 1, stdout: '{"loggedIn": true}', stderr: "" }, `${loggedOut}${retry}`],
        [{ status: 1, stdout: "", stderr: "error: unknown command 'auth'\n" }, `${loggedOut} (claude auth status: error: unknown command 'auth')${retry}`],
        [{ status: null, stdout: "", error: new Error("spawnSync claude EACCES") }, `${loggedOut} (claude auth status: spawnSync claude EACCES)${retry}`],
        [{ status: null, stdout: "", error: Object.assign(new Error("spawnSync claude ETIMEDOUT"), { code: "ETIMEDOUT" }) },
            `Claude Code (${claudeBin()}) no ha respondido en un minuto a claude auth status, así que no sé si tiene sesión iniciada. `
            + "Abre claude, comprueba que responde y repite agent-chat-bridge install."]
    ];
    for (const [answer, said] of answers) {
        fake.auth = answer;
        process.exitCode = undefined;
        await cli(["install"]);
        assert.deepEqual([fake.steps, process.exitCode, err.mock.calls.at(-1)], [[], 1, [said]]);
    }
    assert.equal(fake.auth.timeout, 60_000);
});

test("install and uninstall: with Discord's folder blocked they say why and change nothing", async () => {
    asExecutable();
    fake.blocked = "sin acceso";
    await cli(["install", "--dictation"]);
    assert.deepEqual([fake.steps, process.exitCode, existsSync(state()), existsSync(skill())], [[], 1, false, false]);
    process.exitCode = undefined;
    await cli(["uninstall"]);
    assert.deepEqual([fake.steps, process.exitCode], [[], 1], "a patch left without its files would break Discord");
    assert.deepEqual([out.mock.calls, err.mock.calls], [[], [["sin acceso"], ["sin acceso"]]]);
});

test("install: where macOS's helper app reads Discord's folder, it is asked first, and while it can't nothing changes", async () => {
    asExecutable();
    fake.handed = false;
    await cli(["install"]);
    assert.deepEqual([fake.steps, existsSync(state()), existsSync(skill())], [["hand over access"], false, false]);
    Object.assign(fake, { handed: true, steps: [] });
    await cli(["install"]);
    assert.deepEqual(fake.steps, ["hand over access", "patch install", "repatch install"]);
});

test("uninstall and check-discord: where macOS's helper app reads Discord's folder, it does all of them", async () => {
    asExecutable();
    fake.handed = true;
    await cli(["uninstall"]);
    await cli(["check-discord"]);
    assert.deepEqual(fake.steps, ["hand over uninstall", "hand over check-discord"]);
});

test("check-discord: with Discord's folder blocked it says why instead of checking", async () => {
    fake.blocked = "sin acceso";
    await cli(["check-discord"]);
    assert.deepEqual([fake.steps, err.mock.calls, process.exitCode], [[], [["sin acceso"]], 1]);
});

const WORKER = () => join(state(), "dictation", "worker");
const HF = () => join(WORKER(), ".venv", "bin", "hf");
const MODEL = "mlx-community/whisper-large-v3-turbo";

test("install --dictation: installs the worker with the uv it carries and downloads the model, before it patches", async () => {
    asExecutable(true);
    await cli(["install", "--dictation"]);
    assert.deepEqual(fake.steps, [`setUpDictation ${join(state(), "tools", "uv")} ${WORKER()} false`, `${HF()} download ${MODEL} inherit`,
        "patch install", "repatch install"]);
    assert.equal(readFileSync(join(WORKER(), "worker.py"), "utf8"), "worker");
    assert.equal(out.mock.calls[0]?.[0], `Dictado: descargando el modelo ${MODEL} (unos 1,6 GB) en la caché de Hugging Face.`);
    assert.equal(process.exitCode, undefined);
});

test("install --dictation: where the worker can't run it installs the rest, as setup-dictation says", async () => {
    asExecutable(true);
    fake.canRun = false;
    await cli(["install", "--dictation"]);
    assert.deepEqual(fake.steps.slice(1), ["patch install", "repatch install"]);
});

test("install --dictation: a failed install or download stops before the patch, with its code; an executable without Dictation says so", async () => {
    asExecutable(true);
    fake.sync = 3;
    await cli(["install", "--dictation"]);
    assert.deepEqual([fake.steps.length, process.exitCode], [1, 3]);
    Object.assign(fake, { sync: 0, download: 4, steps: [] });
    await cli(["install", "--dictation"]);
    assert.deepEqual([fake.steps.length, process.exitCode], [2, 4]);
    assert.deepEqual(err.mock.calls.at(-1), [`Dictado: no se ha podido descargar el modelo ${MODEL}. Repite agent-chat-bridge install --dictation.`]);
    Object.assign(fake, { download: null, steps: [] });
    await cli(["install", "--dictation"]);
    assert.equal(process.exitCode, 1, "a download a signal ended");
    vi.resetModules();
    rmSync(join(state(), "tools"), { recursive: true });
    asExecutable(false);
    Object.assign(fake, { steps: [] });
    process.exitCode = undefined;
    await cli(["install", "--dictation"]);
    assert.deepEqual([fake.steps, process.exitCode], [[], 2]);
    assert.deepEqual(err.mock.calls.at(-1), ["Este ejecutable no trae el dictado: solo lo trae el de Mac con Apple Silicon. Instala sin --dictation."]);
});

test("install: any other option prints the usage and installs nothing", async () => {
    asExecutable();
    await cli(["install", "--all"]);
    assert.deepEqual([fake.steps, process.exitCode, existsSync(state())], [[], 2, false]);
    assert.deepEqual(err.mock.calls, [["Uso: agent-chat-bridge install [--dictation]"]]);
});

test("uninstall: takes the patch, the check, the skill and the files away, in that order, keeps the settings, and says to delete the executable", async () => {
    asExecutable();
    await cli(["install"]);
    writeFileSync(join(state(), "settings.json"), "{}");
    await cli(["keep-classic", "on"]);
    assert.equal(existsSync(join(state(), "keep-classic")), true);
    fake.steps = [];
    await cli(["uninstall"]);
    assert.deepEqual(fake.steps, ["patch uninstall", "repatch uninstall"], "a patch that can't be removed stops it with all in place");
    assert.deepEqual([skill(), join(state(), "mod"), join(state(), "skills")].filter(existsSync), []);
    assert.equal(existsSync(join(state(), "settings.json")), true);
    assert.equal(existsSync(join(state(), "keep-classic")), false, "the classic Discord was kept for the plugins");
    assert.deepEqual(out.mock.calls.at(-1), [`agent-chat-bridge desinstalado; tus ajustes siguen en ${state()}. Para terminar, borra ${process.execPath}.`]);
    fake.patched = false;
    fake.steps = [];
    await cli(["uninstall"]);
    assert.deepEqual(fake.steps, ["repatch uninstall"], "an unpatched Discord has no patch to remove");
});

test("install and uninstall: in a clone they do nothing and say how a clone installs", async () => {
    for (const command of ["install", "uninstall"]) {
        await cli([command]);
        assert.equal(process.exitCode, 2);
    }
    assert.deepEqual(fake.steps, []);
    assert.deepEqual(err.mock.calls, Array(2).fill(["En un clon del repo no se usa install ni uninstall: Discord se parchea con pnpm "
        + "inject, la comprobación con pnpm repatch install, y la skill y el comando con pnpm links (AGENTS.md, «Commands»)."]));
});

test("the steps: inject and uninject patch, check-discord runs both checks, repatch passes its command on", async () => {
    await cli(["inject"]);
    await cli(["uninject"]);
    await cli(["check-discord"]);
    await cli(["repatch", "run"]);
    assert.deepEqual(fake.steps, ["patch install", "patch uninstall", "check code", "check css", "repatch run"]);
});

test("keep-classic: passes its word on, and needs no access to Discord's folder", async () => {
    fake.blocked = "sin acceso";
    await cli(["keep-classic", "off"]);
    assert.equal(readFileSync(join(state(), "keep-classic"), "utf8"), "no");
    await cli(["keep-classic"]);
    assert.match(out.mock.calls.at(-1)?.[0], /^agent-chat-bridge deja que Discord elija/);
    assert.deepEqual([fake.steps, process.exitCode], [[], undefined]);
});

test("--version prints the version, and the help lists the CLI's own commands after Discord's", async () => {
    await cli(["--version"]);
    assert.deepEqual(out.mock.calls, [[pkg.version]]);
    const { buildRequest } = await import("../scripts/agent-chat-bridge.mjs");
    const help = /** @type {{ help: string }} */ (buildRequest([])).help;
    assert.match(help, /\nInstalación y parche:\n {2}install {7}instala el parche/);
    assert.match(help, /\n {2}keep-classic {2}on o off: si Discord elige para tu cuenta Phoenix, su app nueva, donde los plugins no funcionan, mantener el Discord clásico o no; sin nada, dice qué elegiste\n/);
    assert.match(help, /\n {2}repatch {7}la comprobación programada.*\n {2}--version {5}muestra la versión$/);
});
