// The re-patch after a Discord update (scripts/repatch.mjs) and the shared check of a running Discord
// (scripts/discord-app.mjs), with the machine faked: the commands it runs and what each answers, the clock, and a
// temporary HOME. Run with `pnpm test`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeEach, test, vi } from "vitest";

const REPO = fileURLToPath(new URL("..", import.meta.url));

/**
 * The machine: Discord's state, what each command answers, and every command run, in order. It is a Mac on every
 * system the suite runs on, with its paths, so scripts/os/index.mjs picks the macOS module; the others are tested on
 * their own fakes in test/os.test.mjs.
 */
const { machine, platform } = vi.hoisted(() => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin" });
    return { machine: /** @type {any} */ ({}), platform };
});
afterAll(() => void Object.defineProperty(process, "platform", { value: platform }));
vi.mock("node:path", async original => (await import("../dictation/test/posix-path.mjs")).posixPath(original));
const fresh = () => ({
    home: "",
    installed: true,
    patched: false,
    running: true,
    quits: true,
    version: "0.0.422",
    dirty: "",
    check: true,
    answer: true,
    build: true,
    inject: true,
    install: true,
    setup: true,
    at: "",
    remote: [],
    /** The git commands whose remote stops answering. */
    hangs: [],
    notes: "",
    loaded: false,
    bootout: true,
    bootstrap: true,
    missing: "",
    pgrepStatus: 1,
    pgrepMissing: "",
    onSleep: () => { },
    onDialog: () => { },
    onOpen: () => { },
    onCheck: () => { },
    runs: [],
    piped: [],
    sleeps: [],
    cwds: new Set(),
    release: null,
    files: {},
    downloads: [],
    sync: 0,
    processes: [],
    /** The error code of reading Discord's data folder, as macOS 27 answers an app the user hasn't allowed. */
    unreadable: "",
    /** What the helper app answers to the step it is started for, or null when it ends without an answer. */
    helper: null,
    /** Whether the helper app never ends, and whether check-discord doesn't; and how long each was waited for. */
    silentHelper: false,
    slowCheck: false,
    timeouts: []
});

vi.mock("node:os", async original => ({ ...(/** @type {any} */ (await original())), homedir: () => machine.home, userInfo: () => ({ uid: 501 }) }));
/** GitHub's releases, for the executable: the latest one, and the files it downloads by URL. */
vi.mock("../scripts/release-feed.mjs", () => ({
    ANSWER_WAIT_MS: 60_000,
    latestRelease: async () => machine.release,
    download: async url => {
        machine.downloads.push(url);
        return machine.files[url];
    }
}));
/** Dictation's packages, which the executable's apply installs again where they were. */
vi.mock("../scripts/setup-dictation.mjs", () => ({
    setUpDictation: (uv, project, dev) => {
        machine.runs.push(`setUpDictation ${uv} ${project} ${dev}`);
        return machine.sync;
    }
}));
/** A release key of the test's own, whose private half signs the fake releases. */
vi.mock("../scripts/release-key.mjs", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    machine.keys ??= generateKeyPairSync("ed25519");
    return { RELEASE_KEY: machine.keys.publicKey };
});
/**
 * The Discord installed in /Applications: whether it has its app.asar, whether it is patched, and the version its
 * build_info.json says. The launcher's layout, under the temporary HOME, is made of real files (`launcher` below).
 */
vi.mock("node:fs", async original => {
    const fs = /** @type {any} */ (await original());
    const resources = "/Applications/Discord.app/Contents/Resources";
    return {
        ...fs,
        readdirSync: (path, options) => {
            if (machine.unreadable && path === `${machine.home}/Library/Application Support/discord`)
                throw Object.assign(new Error(`${machine.unreadable}, scandir '${path}'`), { code: machine.unreadable });
            return fs.readdirSync(path, options);
        },
        existsSync: path => path === `${resources}/app.asar` ? machine.installed : path === `${resources}/_app.asar` ? machine.patched : fs.existsSync(path),
        readFileSync: (path, encoding) => path === `${resources}/build_info.json`
            ? machine.version ? JSON.stringify({ releaseChannel: "stable", version: machine.version }) : fs.readFileSync(`${machine.home}/none`, encoding)
            : fs.readFileSync(path, encoding)
    };
});
vi.mock("node:timers/promises", () => ({
    setTimeout: async ms => {
        machine.sleeps.push(ms);
        machine.onSleep();
    }
}));
vi.mock("node:child_process", async () => {
    const fs = /** @type {typeof import("node:fs")} */ (await vi.importActual("node:fs"));
    /** What osacompile leaves: the applet under its default name, its Info.plist and the compiled source. */
    const compile = (app, source) => {
        fs.mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
        fs.mkdirSync(join(app, "Contents", "Resources", "Scripts"), { recursive: true });
        fs.writeFileSync(join(app, "Contents", "MacOS", "applet"), "");
        fs.writeFileSync(join(app, "Contents", "Info.plist"), "");
        fs.writeFileSync(join(app, "Contents", "Resources", "Scripts", "main.scpt"), source);
    };
    /** The clone: the tag it is at, the remote's tags, the notes of a fetched tag, and the checkouts made. */
    const git = (args, answer, options) => {
        if (args[0] === "status") return answer(true, machine.dirty);
        // A remote that stops answering: without a timeout the check would wait forever, with one Node ends git.
        if (machine.hangs.includes(args[0])) {
            if (options.timeout === undefined) throw new Error(`git ${args[0]} would hang`);
            return { error: Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" }), status: null, stdout: "", stderr: "" };
        }
        if (args[0] === "describe") return answer(Boolean(machine.at), `${machine.at}\n`, "fatal: no tag exactly matches\n");
        if (args[0] === "ls-remote") return answer(machine.remote !== null, (machine.remote ?? []).map(tag => `0123abc\trefs/tags/${tag}\n`).join(""), "fatal: unable to access\n");
        if (args[0] === "tag") return answer(true, `${machine.notes}\n`);
        if (args[0] === "checkout") machine.at = args[2];
        return answer(true);
    };
    return {
        execFileSync: (command, args, options) => {
            assert.deepEqual([command, args, options], ["pgrep", ["-x", "Discord"], { stdio: "ignore" }]);
            machine.runs.push(command);
            if (machine.pgrepMissing) throw Object.assign(new Error(`spawnSync pgrep ${machine.pgrepMissing}`), { code: machine.pgrepMissing });
            if (!machine.running) throw Object.assign(new Error("pgrep"), { status: machine.pgrepStatus });
        },
        spawnSync: (command, args, options) => {
            machine.runs.push([command, ...args].join(" "));
            machine.cwds.add(options.cwd);
            if (options.stdio === "pipe") machine.piped.push(command);
            if (command === machine.missing) return { error: new Error(`spawnSync ${command} ENOENT`), status: null };
            const answer = (ok, stdout = "", stderr = "") => ({ status: ok ? 0 : 1, stdout: options.stdio === "pipe" ? stdout : null, stderr: options.stdio === "pipe" ? stderr : null });
            const line = args.join(" ");
            if (args[0] === "-W" || command === "pnpm") machine.timeouts.push(options.timeout);
            if ((args[0] === "-W" && machine.silentHelper) || (line === "check-discord" && machine.slowCheck)) {
                return { ...answer(false, "first check passed\n"), error: Object.assign(new Error(`spawnSync ${command} ETIMEDOUT`), { code: "ETIMEDOUT" }), status: null };
            }
            if (command === "git") return git(args, answer, options);
            if (line === "check-discord") machine.onCheck();
            if (command === "pnpm") return answer({ "check-discord": machine.check, build: machine.build, inject: machine.inject, "install --frozen-lockfile": machine.install, bootstrap: machine.setup }[line]);
            // The release's executable, run for its own steps.
            if (command === process.execPath) return answer({ "check-discord": machine.check, inject: machine.inject }[line]);
            if (command === "ps") return answer(true, machine.processes.map(path => `${path}\n`).join(""));
            if (command === "launchctl" && args[0] === "print") return answer(machine.loaded);
            if (command === "launchctl") return answer(args[0] === "bootout" ? machine.bootout : machine.bootstrap);
            if (line.includes("display dialog")) machine.onDialog();
            if (line.includes("display dialog")) return answer(machine.answer, "button returned:yes\n", "execution error: User canceled. (-128)\n");
            if (line.includes("quit app")) machine.running = !machine.quits;
            if (line === "-a Discord") {
                machine.running = true;
                machine.onOpen();
            }
            if (args[0] === "-W" && machine.helper) fs.writeFileSync(args[6].split("=")[1], JSON.stringify(machine.helper));
            if (command === "osacompile") compile(args[1], args[3]);
            if (command === "osadecompile") return answer(true, `${fs.readFileSync(args[0], "utf8")}\n`);
            return answer(true);
        }
    };
});

let logged, errors;
beforeEach(() => {
    Object.assign(machine, fresh(), { home: mkdtempSync(join(tmpdir(), "repatch-")) });
    logged = vi.spyOn(console, "log").mockImplementation(() => { });
    errors = vi.spyOn(console, "error").mockImplementation(() => { });
    process.exitCode = undefined;
    vi.resetModules();
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(machine.home, { recursive: true, force: true });
    process.exitCode = undefined;
});

const main = async command => (await import("../scripts/repatch.mjs")).main(command);
const state = name => join(machine.home, "Library", "Application Support", "agent-chat-bridge", name);
const SEEN = () => state("repatch-seen-version");
const KEEP_CLOSED = () => state("repatch-keep-closed");
const PLIST = () => join(machine.home, "Library", "LaunchAgents", "local.agent-chat-bridge.repatch.plist");
const LOG = () => join(machine.home, "Library", "Logs", "agent-chat-bridge-repatch.log");
const NAME = "Reparchear Discord (agent-chat-bridge)";
const HELPER = () => join(machine.home, "Library", "Application Support", "agent-chat-bridge", `${NAME}.app`);
const APPLY = () => join(machine.home, "Library", "Application Support", "agent-chat-bridge", "repatch-apply.sh");
const RUN = () => join(machine.home, "Library", "Application Support", "agent-chat-bridge", "repatch-run.sh");
const SETTINGS = "open x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles";
const notification = text => `osascript -e display notification ${JSON.stringify(text)} with title "agent-chat-bridge"`;
const DONE = notification("Discord 0.0.422 vuelve a estar parcheado.");
/** What needs the user: a dialog that stays until they close it. */
const failure = text => `osascript -e display dialog ${JSON.stringify(text)} with title "agent-chat-bridge"`
    + ' buttons {"Aceptar"} default button "Aceptar" with icon caution';
const LATER = "Si ahora no, lo haré cuando tengas Discord cerrado.";
const QUESTION = "Discord se ha actualizado a 0.0.422 y ha perdido el parche de agent-chat-bridge, que encaja con el código nuevo. "
    + `¿Lo pongo? Discord se cerrará y se volverá a abrir; si estás en una llamada, se cortará. ${LATER}`;
const question = text => `osascript -e display dialog ${JSON.stringify(text)} with title "agent-chat-bridge"`
    + ' buttons {"Ahora no", "Cerrar y parchear"} default button "Cerrar y parchear" cancel button "Ahora no" with icon caution';
const DIALOG = question(QUESTION);
/** What a run does up to the question, on an unpatched Discord it hasn't seen, and on the yes. */
const UP_TO_QUESTION = ["git status --porcelain", "pnpm check-discord", "pgrep", DIALOG];
const QUIT = 'osascript -e quit app "Discord"';
const OPEN = "open -a Discord";
/** Quitting a running Discord and having the helper patch it. */
const PATCHED = () => ["pgrep", "pgrep", QUIT, "pgrep", `open ${HELPER()}`];
const STILL_RUNNING = failure("Discord no se ha cerrado, así que no le he puesto el parche. Lo haré cuando lo tengas cerrado.");
/** How a run ends in a clone that isn't at a release tag, as a development one: it looks for no release. */
const DESCRIBE = "git describe --tags --exact-match --match v* HEAD";

test("discord-app: the patch's files sit in Discord's resources folder, whose build_info.json says its version", async () => {
    const app = await import("../scripts/discord-app.mjs");
    assert.deepEqual([app.resources(), app.asar(), app.original(), app.discordVersion()], [
        "/Applications/Discord.app/Contents/Resources", "/Applications/Discord.app/Contents/Resources/app.asar",
        "/Applications/Discord.app/Contents/Resources/_app.asar", "0.0.422"
    ]);
    machine.installed = false;
    assert.throws(app.resources, { message: NOT_FOUND });
});

const NOT_FOUND = "No encuentro Discord instalado. Si acabas de instalarlo, ábrelo una vez: en Windows y "
    + "Linux se instala al arrancar. En Linux, Flatpak y Snap no son compatibles: instala el .deb o el .tar.gz.";
const DISCORD = () => join(machine.home, "Library", "Application Support", "discord");
const APP_STATE = () => join(DISCORD(), "install-state", "app.toml");
const appResources = version => join(DISCORD(), `app-${version}`, "Discord.app", "Contents", "Resources");
/** Discord since 0.0.424: a launcher in /Applications, and each version's app folder. */
function launcher(...versions) {
    machine.installed = false;
    mkdirSync(dirname(APP_STATE()), { recursive: true });
    for (const version of versions) {
        mkdirSync(appResources(version), { recursive: true });
        writeFileSync(join(appResources(version), "build_info.json"), JSON.stringify({ releaseChannel: "stable", version }));
    }
}

test("discord-app: under the launcher, the patch's files sit in the newest app folder, though closing Discord points app.toml back at the old one", async () => {
    launcher("0.0.9", "0.0.423", "0.0.424");
    writeFileSync(APP_STATE(), 'next = "0.0.423"\n');
    const app = await import("../scripts/discord-app.mjs");
    const resources = appResources("0.0.424");
    assert.deepEqual([app.resources(), app.asar(), app.original(), app.discordVersion()],
        [resources, join(resources, "app.asar"), join(resources, "_app.asar"), "0.0.424"]);
});

test("discord-app: the app in /Applications wins while it has its app.asar, patched or not, though the next version is already copied", async () => {
    launcher("0.0.424");
    machine.installed = true;
    const app = await import("../scripts/discord-app.mjs");
    assert.equal(app.resources(), "/Applications/Discord.app/Contents/Resources");
    Object.assign(machine, { installed: false, patched: true });
    assert.equal(app.resources(), "/Applications/Discord.app/Contents/Resources", "between the patch's rename and its loader");
});

test("discord-app: the launcher before it has set up any version is no Discord", async () => {
    launcher();
    assert.throws((await import("../scripts/discord-app.mjs")).resources, { message: NOT_FOUND });
});

const RAN_UNPATCHED = () => state("ran-unpatched");
/** The executable of a version's app folder, as `ps` lists a Discord running from it. */
const executable = version => join(DISCORD(), `app-${version}`, "Discord.app", "Contents", "MacOS", "Discord");
/** The processes of a Discord started from it: its own code starts the helpers, once Gatekeeper has let it run. */
const started = version => [executable(version), join(DISCORD(), `app-${version}`, "Discord.app", "Contents", "Frameworks", "Discord Helper.app", "Contents", "MacOS", "Discord Helper")];
const NOT_RUN = "Esta versión de Discord aún no ha arrancado sin parche, y si la parcheo ahora macOS la dará por dañada y no "
    + "la dejará abrir. Abre Discord (si ya está abierto, ciérralo y vuelve a abrirlo), espera a que cargue y repite: te "
    + "pedirá que lo cierres.";
const PS = "ps -xo comm=";

test("discord-app: the app in /Applications can be patched at once, without looking at what runs", async () => {
    const app = await import("../scripts/discord-app.mjs");
    assert.equal(app.patchBlocked(), null);
    machine.installed = false;
    assert.equal(app.patchBlocked(), null, "no Discord: the patch fails saying it isn't installed");
    assert.deepEqual(machine.runs, []);
});

test("discord-app: under the launcher, a version is patched only once Discord has run from it unpatched, which it notes", async () => {
    launcher("0.0.424");
    const app = await import("../scripts/discord-app.mjs");
    machine.processes = ["/usr/sbin/cfprefsd"];
    assert.equal(app.patchBlocked(), NOT_RUN, "Discord is closed");
    assert.equal(existsSync(RAN_UNPATCHED()), false);
    machine.processes = [executable("0.0.424")];
    assert.equal(app.patchBlocked(), NOT_RUN, "started, but Gatekeeper may still be scanning it");
    machine.processes = started("0.0.424");
    assert.equal(app.patchBlocked(), null, "running from it");
    machine.processes = [];
    assert.equal(app.patchBlocked(), null, "closed after it ran");
    assert.equal(readFileSync(RAN_UNPATCHED(), "utf8"), appResources("0.0.424"));
    launcher("0.0.425");
    assert.equal(app.patchBlocked(), NOT_RUN, "the next version hasn't run");
    assert.deepEqual(machine.runs, Array(5).fill(PS));
});

test("discord-app: under the launcher, a Discord running from another version is named, with the one that has to start", async () => {
    launcher("0.0.424", "0.0.425");
    machine.processes = started("0.0.424");
    const { patchBlocked } = await import("../scripts/discord-app.mjs");
    assert.equal(patchBlocked(), "Discord está abierto desde app-0.0.424, pero la versión que hay que parchear es app-0.0.425, que aún no ha "
        + "arrancado. Cierra Discord del todo (Cmd+Q), ábrelo, espera a que cargue y repite. Si vuelve a salir esto, Discord no está pasando a "
        + "app-0.0.425: no se puede parchear hasta que lo haga.");
    assert.equal(existsSync(RAN_UNPATCHED()), false);
});

test("discord-app: under the launcher, helpers listed without their path ran from the only version there is, and with several the user is told so", async () => {
    const { patchBlocked } = await import("../scripts/discord-app.mjs");
    launcher("0.0.424");
    machine.processes = ["(Discord)", "My Discord Helper"];
    assert.equal(patchBlocked(), NOT_RUN, "no helper of Discord's yet, so Gatekeeper may still be scanning it");
    for (const name of ["Discord Helper (Renderer)", "(Discord Helper ()"]) {
        machine.processes = ["(Discord)", name];
        assert.equal(patchBlocked(), null, name);
        assert.equal(readFileSync(RAN_UNPATCHED(), "utf8"), appResources("0.0.424"));
        rmSync(RAN_UNPATCHED());
    }
    launcher("0.0.425");
    assert.equal(patchBlocked(), "Discord está abierto, pero macOS no dice desde qué carpeta, y hay varias (app-0.0.424, app-0.0.425): no sé si "
        + "la versión que hay que parchear ya ha arrancado, y sin saberlo macOS podría darla por dañada. Cierra Discord del todo (Cmd+Q), "
        + "ábrelo, espera un minuto a que borre la versión anterior y repite.");
    assert.equal(existsSync(RAN_UNPATCHED()), false);
});

test("discord-app: under the launcher, a version patched already can be patched again: a new loader changes nothing for Gatekeeper", async () => {
    launcher("0.0.424");
    writeFileSync(join(appResources("0.0.424"), "_app.asar"), "");
    assert.equal((await import("../scripts/discord-app.mjs")).patchBlocked(), null);
    assert.deepEqual(machine.runs, []);
});

test("inject: under the launcher, it refuses to patch a version that hasn't run unpatched, saying what to do, and restores any", async () => {
    launcher("0.0.424");
    machine.running = false;
    vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${code}`);
    });
    const { patch } = await import("../scripts/inject.mjs");
    assert.throws(() => patch("install"), { message: "exit 1" });
    assert.deepEqual(errors.mock.calls, [[NOT_RUN]]);
    assert.deepEqual(machine.runs, [PS], "nothing patched, and Discord not even looked for");
    assert.throws(() => patch("uninstall"), { message: "exit 1" });
    assert.deepEqual(errors.mock.calls.at(-1), ["Discord no está parcheado."], "not refused: it got to the restore");
});

/** Discord's launcher set to start Phoenix, as Discord's servers or its own switch leave its settings. */
const LAUNCHER_SETTINGS = () => join(DISCORD(), "launcher_settings.toml");
const choosePhoenix = () => writeFileSync(LAUNCHER_SETTINGS(), 'distribution = "phoenix"\n');
const startsClassic = () => readFileSync(LAUNCHER_SETTINGS(), "utf8") === 'distribution = "app"\n';
const PHOENIX_RUNNING = () => join(DISCORD(), "phoenix-2.0.101652", "Discord.app", "Contents", "MacOS", "Discord");
const CHOICE = () => state("keep-classic");
const chosen = () => existsSync(CHOICE()) ? readFileSync(CHOICE(), "utf8") : null;
function choose(answer) {
    mkdirSync(dirname(CHOICE()), { recursive: true });
    writeFileSync(CHOICE(), answer);
}
/** A version that has run unpatched, so macOS lets it be patched. */
function ran(version) {
    mkdirSync(dirname(RAN_UNPATCHED()), { recursive: true });
    writeFileSync(RAN_UNPATCHED(), appResources(version));
}
const patched = version => writeFileSync(join(appResources(version), "_app.asar"), "");
const choice = (text, yes, no) => `osascript -e display dialog ${JSON.stringify(text)} with title "agent-chat-bridge"`
    + ` buttons {"${no}", "${yes}"} default button "${yes}" cancel button "${no}" with icon caution`;
const KEEP = choice("Discord ha elegido para tu cuenta Phoenix, su app nueva, y los plugins de agent-chat-bridge no funcionan en ella. ¿Mantengo "
    + "el Discord clásico, con los plugins? Haré que Discord se abra siempre en el clásico, aunque Discord vuelva a elegir Phoenix para tu cuenta. "
    + "Si Discord está abierto, habrá que cerrarlo, y si estás en una llamada, se cortará. Podrás cambiarlo con agent-chat-bridge keep-classic off, "
    + "o con el botón del propio Discord para pasar a Phoenix.", "Mantener el clásico", "Dejar Phoenix");
const RESTART = choice("Discord se ha abierto en Phoenix, su app nueva, donde los plugins no funcionan, porque ha vuelto a elegirla para tu cuenta. "
    + "Ya he hecho que la próxima vez se abra en el clásico. ¿Lo reinicio ahora? Si estás en una llamada, se cortará.", "Reiniciar Discord", "Ahora no");
const SET_BACK = ["Discord's launcher was set to start Phoenix: it starts the classic app again"];
/** The check, run afresh: what it did besides looking at what runs. */
async function check() {
    machine.runs = [];
    vi.resetModules();
    await main("run");
    return actions();
}

test("inject: where Discord's launcher starts Phoenix, it asks whether to keep the classic app; on a no it patches nothing, and asks again the next time", async () => {
    launcher("0.0.428");
    choosePhoenix();
    Object.assign(machine, { running: false, answer: false });
    throwingExit();
    const { patch } = await import("../scripts/inject.mjs");
    for (let time = 0; time < 2; time++) {
        machine.runs = [];
        assert.throws(() => patch("install"), { message: "exit 1" });
        assert.deepEqual(machine.runs, [KEEP]);
        assert.deepEqual(errors.mock.calls.at(-1), ["No se ha parcheado nada: Discord se abre en Phoenix, su app nueva, y los plugins no funcionan en "
            + "ella. Para mantener el Discord clásico, repite y elige «Mantener el clásico» en la ventana que sale."]);
        assert.deepEqual([chosen(), startsClassic()], ["no", false]);
    }
    machine.runs = [];
    assert.throws(() => patch("uninstall"), { message: "exit 1" });
    assert.deepEqual(errors.mock.calls.at(-1), ["Discord no está parcheado."], "it got to the restore");
    assert.deepEqual(actions(), [], "without asking");
});

test("inject: on a yes Discord's launcher starts the classic app, and from then on it is set back without asking", async () => {
    launcher("0.0.428");
    throwingExit();
    const { patch } = await import("../scripts/inject.mjs");
    for (const runs of [[KEEP], []]) {
        choosePhoenix();
        machine.runs = [];
        assert.throws(() => patch("install"), { message: "exit 1" });
        assert.deepEqual(actions(), runs);
        assert.deepEqual([chosen(), startsClassic()], ["yes", true]);
        assert.deepEqual(errors.mock.calls.at(-1), [NOT_RUN], "it went on: this version hasn't run yet");
    }
});

test("repatch: a closed Discord set to start Phoenix is kept in the classic app on one yes, and patched without opening it", async () => {
    launcher("0.0.428");
    choosePhoenix();
    machine.running = false;
    ran("0.0.428");
    assert.deepEqual(await check(), [KEEP, "git status --porcelain", "pnpm check-discord", `open ${HELPER()}`, DESCRIBE]);
    assert.deepEqual([chosen(), startsClassic(), existsSync(KEEP_CLOSED())], ["yes", true, true]);
    assert.deepEqual(logged.mock.calls[0], SET_BACK);
});

test("repatch: on the yes an open Discord is restarted into the classic app, patched first if it isn't, with no other question", async () => {
    launcher("0.0.428");
    choosePhoenix();
    machine.processes = [PHOENIX_RUNNING()];
    ran("0.0.428");
    assert.deepEqual(await check(), [KEEP, "git status --porcelain", "pnpm check-discord", QUIT, `open ${HELPER()}`, DESCRIBE]);
    assert.equal(existsSync(KEEP_CLOSED()), false, "apply opens it again");
    // Patched already, as when Discord's servers chose Phoenix after the install.
    rmSync(CHOICE());
    choosePhoenix();
    patched("0.0.428");
    machine.running = true;
    assert.deepEqual(await check(), [KEEP, QUIT, OPEN, DESCRIBE]);
    assert.equal(startsClassic(), true);
});

test("repatch: a version that hasn't run yet starts once unpatched on that same yes, always in the classic app though that run chooses Phoenix again", async () => {
    launcher("0.0.428");
    choosePhoenix();
    machine.processes = [PHOENIX_RUNNING()];
    /** @type {boolean[]} */
    const opened = [];
    machine.onOpen = () => {
        opened.push(startsClassic());
        machine.processes = started("0.0.428");
        choosePhoenix();
    };
    assert.deepEqual(await check(), [KEEP, "git status --porcelain", "pnpm check-discord", QUIT, OPEN, "pnpm check-discord", QUIT, `open ${HELPER()}`, DESCRIBE]);
    Object.assign(machine, { runs: [], running: false });
    vi.resetModules();
    insideHelper();
    await main("apply");
    assert.ok(machine.runs.includes(OPEN));
    assert.deepEqual(opened, [true, true], "each time it was opened");
});

test("repatch: where the patch no longer fits, the yes still brings the classic app back, without the plugins", async () => {
    launcher("0.0.428");
    choosePhoenix();
    machine.check = false;
    ran("0.0.428");
    assert.deepEqual(await check(), [KEEP, "git status --porcelain", "pnpm check-discord", NO_FIT("0.0.428"), QUIT, OPEN, DESCRIBE]);
});

test("repatch: on a no, Phoenix stays, nothing is patched, and the check doesn't ask again", async () => {
    launcher("0.0.428");
    choosePhoenix();
    machine.answer = false;
    assert.deepEqual(await check(), [KEEP, DESCRIBE], "it still looks for a release");
    assert.match(logged.mock.calls.at(-1)[0], /^Discord's launcher starts Phoenix, and the user leaves it: .*User canceled/);
    assert.deepEqual(await check(), [DESCRIBE]);
    assert.deepEqual(logged.mock.calls.at(-1), ["Discord's launcher starts Phoenix, and the user leaves it"]);
    assert.deepEqual([chosen(), startsClassic()], ["no", false]);
});

test("repatch: after the yes, the launcher is set back without asking, and a Discord open in the classic app isn't touched", async () => {
    launcher("0.0.428");
    patched("0.0.428");
    choose("yes");
    choosePhoenix();
    machine.processes = started("0.0.428");
    assert.deepEqual(await check(), [DESCRIBE]);
    assert.equal(startsClassic(), true);
    assert.deepEqual(logged.mock.calls, [SET_BACK]);
});

test("repatch: after the yes, a Discord opened in Phoenix is restarted only on another yes, asked once, as that can cut a call", async () => {
    launcher("0.0.428");
    patched("0.0.428");
    choose("yes");
    choosePhoenix();
    Object.assign(machine, { processes: [PHOENIX_RUNNING()], answer: false });
    assert.deepEqual(await check(), [RESTART, DESCRIBE]);
    assert.deepEqual([chosen(), startsClassic()], ["yes", true], "the next start is the classic app's all the same");
    assert.deepEqual(await check(), [DESCRIBE], "not asked again while Phoenix stays open");
    choosePhoenix();
    machine.answer = true;
    assert.deepEqual(await check(), [RESTART, QUIT, OPEN, DESCRIBE]);
});

test("repatch: a Phoenix that doesn't close is left open, and the user told that the next start is the classic app's", async () => {
    launcher("0.0.428");
    patched("0.0.428");
    choosePhoenix();
    machine.quits = false;
    assert.deepEqual(await check(), [KEEP, QUIT, failure("Discord no se ha cerrado, así que sigue como estaba. Cuando lo cierres y lo abras, saldrá el "
        + "clásico."), DESCRIBE]);
});

test("repatch: without any version of the classic app, the yes has the launcher set one up", async () => {
    launcher();
    choosePhoenix();
    assert.deepEqual(await check(), [KEEP, QUIT, OPEN, DESCRIBE]);
    assert.deepEqual(logged.mock.calls, [SET_BACK, ["Discord is not installed"]]);
});

test("repatch: the whole app in /Applications, which came before the launcher, is never Phoenix", async () => {
    launcher("0.0.428");
    choosePhoenix();
    Object.assign(machine, { installed: true, patched: true });
    assert.deepEqual(await check(), [DESCRIBE]);
    assert.equal(startsClassic(), false);
});

test("keep-classic: Discord is opened as its launcher is set, but for who keeps the classic app", async () => {
    launcher("0.0.428");
    choosePhoenix();
    const { openDiscord } = await import("../scripts/keep-classic.mjs");
    openDiscord();
    choose("no");
    openDiscord();
    assert.equal(startsClassic(), false);
    choose("yes");
    openDiscord();
    assert.equal(startsClassic(), true);
    openDiscord();
    assert.deepEqual(actions(), Array(4).fill(OPEN));
});

test("keep-classic: the command says what the user chose, or changes it, without touching Discord", async () => {
    const { command } = await import("../scripts/keep-classic.mjs");
    const unset = "Aún no has elegido: si Discord elige Phoenix para tu cuenta, agent-chat-bridge te preguntará si mantiene el clásico.";
    const yes = "agent-chat-bridge mantiene el Discord clásico. Si Discord se abre en Phoenix, ciérralo y ejecuta pnpm inject, o espera a la próxima "
        + "comprobación programada.";
    const no = "agent-chat-bridge deja que Discord elija qué app se abre, la clásica o Phoenix, y no te lo volverá a preguntar. Para mantener la "
        + "clásica: agent-chat-bridge keep-classic on.";
    /** @type {[string | undefined, string, string | null][]} */
    const steps = [[undefined, unset, null], ["on", yes, "yes"], [undefined, yes, "yes"], ["off", no, "no"], [undefined, no, "no"]];
    for (const [word, said, saved] of steps) {
        command(word);
        assert.deepEqual([logged.mock.calls.at(-1), chosen()], [[said], saved]);
    }
    assert.equal(process.exitCode, undefined);
    command("yes");
    assert.deepEqual([errors.mock.calls, process.exitCode, chosen(), logged.mock.calls.length],
        [[["Uso: agent-chat-bridge keep-classic [on|off]"]], 2, "no", steps.length]);
    assert.deepEqual(machine.runs, []);
});

test("update: while the user leaves Phoenix, a release is offered and installed without quitting it, and they are told how to finish", async () => {
    launcher("0.0.428");
    choosePhoenix();
    choose("no");
    Object.assign(machine, { at: "v0.2.0", remote: ["v0.3.0"] });
    await main("run");
    assert.equal(machine.at, "v0.3.0");
    assert.ok(machine.runs.some(run => run.includes("¿La instalo? Discord no se cerrará: se abre en Phoenix, donde los plugins no funcionan.")));
    assert.equal(machine.runs.includes(QUIT), false);
    assert.equal(machine.runs.at(-1), failure("La versión nueva de agent-chat-bridge está instalada, pero Discord se abre en Phoenix, su app nueva, "
        + "en la que los plugins no funcionan. Si quieres volver al Discord clásico, con los plugins, cierra Discord y ejecuta pnpm inject en tu "
        + "terminal."));
});

const NO_ACCESS = () => `macOS protege la carpeta de Discord (${DISCORD()}) y no deja que la lea «${NAME}», la app que lo hace por `
    + "agent-chat-bridge. Ve a Ajustes → Privacidad y seguridad → Archivos y carpetas, activa Discord en esa app (quizá tras pulsar su "
    + "botón ⓘ; si la app no está en la lista, añádela con +) y repite. No se ha cambiado nada en Discord.";
const NEEDS_HELPER = () => state("needs-helper");
const ANSWER = () => state(`helper-answer-${process.pid}.json`);
/** How the helper app is started for a step: an instance of its own, in the background, waited for. */
const handOver = step => `open -W -n -g --env AGENT_CHAT_BRIDGE_STEP=${step} --env AGENT_CHAT_BRIDGE_ANSWER=${ANSWER()} ${HELPER()}`;
/** What whoever runs a command reads while the helper app does its step. */
const ASKING = [`Se lo pido a «${NAME}» y espero su respuesta, 5 minutos como mucho. Mientras tanto no saldrá nada más aquí.`];
/** Makes this process one the helper app started for a step. */
const insideHelper = () => void vi.stubEnv("AGENT_CHAT_BRIDGE_ANSWER", ANSWER());
const throwingExit = () => void vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${code}`);
});

test("discord-app: a Discord folder macOS won't let this program read is told apart from a missing one, and from any other failure", async () => {
    const app = await import("../scripts/discord-app.mjs");
    assert.equal(app.accessBlocked(), null, "no folder");
    launcher("0.0.424");
    assert.equal(app.accessBlocked(), null, "readable");
    for (const code of ["EPERM", "EACCES"]) {
        machine.unreadable = code;
        rmSync(NEEDS_HELPER(), { force: true });
        assert.equal(app.accessBlocked(), NO_ACCESS(), code);
        assert.throws(app.resources, { message: NO_ACCESS() });
    }
    machine.unreadable = "EIO";
    rmSync(NEEDS_HELPER());
    assert.throws(app.accessBlocked, { code: "EIO" });
});

test("discord-app: once denied, only the helper app tries the folder again, as macOS tells the user of every denial", async () => {
    launcher("0.0.424");
    machine.unreadable = "EPERM";
    const app = await import("../scripts/discord-app.mjs");
    app.accessBlocked();
    machine.unreadable = "EIO"; // what another read would throw
    assert.equal(app.accessBlocked(), NO_ACCESS());
    insideHelper();
    machine.unreadable = "";
    assert.equal(app.accessBlocked(), null);
    rmSync(NEEDS_HELPER());
    machine.unreadable = "EPERM";
    assert.equal(app.accessBlocked(), NO_ACCESS());
    assert.equal(existsSync(NEEDS_HELPER()), false, "what the helper is denied says nothing of other programs");
});

test("inject: with Discord's folder blocked, the helper app patches and restores, and this process repeats what it said", async () => {
    launcher("0.0.424");
    Object.assign(machine, { unreadable: "EPERM", helper: { ok: true, stdout: "Discord parcheado\n", stderr: "" } });
    throwingExit();
    const { patch } = await import("../scripts/inject.mjs");
    patch("install");
    assert.deepEqual(machine.runs, [...BUILD_HELPER(), handOver("inject")]);
    assert.match(readFileSync(APPLY(), "utf8"), / 'apply' >> /);
    assert.deepEqual([logged.mock.calls, errors.mock.calls, process.exitCode], [[["Discord parcheado"]], [ASKING], undefined]);
    assert.equal(existsSync(ANSWER()), false, "an answer is read once");
    Object.assign(machine, { runs: [], helper: { ok: false, stdout: "", stderr: "Cierra Discord antes.\n" } });
    assert.throws(() => patch("uninstall"), { message: "exit 1" });
    assert.equal(machine.runs.at(-1), handOver("uninject"));
    assert.deepEqual([logged.mock.calls.length, errors.mock.calls], [1, [ASKING, ASKING, ["Cierra Discord antes."]]]);
});

test("hand over: a helper app that doesn't answer is waited for so long and no more, and the user reads why and where to look", async () => {
    launcher("0.0.424");
    machine.unreadable = "EPERM";
    const { handOver: hand } = await import("../scripts/hand-over.mjs");
    assert.equal(hand("access"), false, "it ended without an answer");
    assert.deepEqual(errors.mock.calls, [ASKING, [`«${NAME}» no ha podido terminar. Mira ${LOG()}.`]]);
    assert.equal(process.exitCode, 1);
    assert.equal(machine.runs.at(-1), handOver("access"), "no setting is opened: nothing says a permission is missing");
    machine.silentHelper = true;
    assert.equal(hand("check-discord"), false);
    assert.deepEqual(errors.mock.calls.slice(2), [[ASKING[0]?.replace("5 minutos", "15 minutos")],
        [`«${NAME}» no ha respondido en 15 minutos, así que dejo de esperar. Si macOS te pregunta algo sobre esa app, permítelo y repite. Si no, `
            + `mira ${LOG()}: dice qué estaba haciendo.`]]);
    assert.throws(() => hand("run"), { message: new RegExp(`^«${NAME.replace(/[()]/g, "\\$&")}» no ha respondido en 4320 minutos`) },
        "no one reads what the scheduled check says: it fails, and a dialog tells");
    assert.deepEqual(machine.timeouts.slice(-3), [300_000, 900_000, 259_200_000]);
});

test("os: without App Management, the app told to the user is the one that tried: the helper in its steps, else the terminal", async () => {
    const { writeHint } = await import("../scripts/os/darwin.mjs");
    const hint = app => `Da a ${app} el permiso Gestión de las apps (Ajustes → Privacidad y seguridad) y repite.`;
    assert.equal(writeHint(), hint("tu terminal"));
    insideHelper();
    assert.equal(writeHint(), hint(`«${NAME}»`));
});

test("hand over: when the helper app can't read the folder, install's question shows the app and the setting, and asks for both permissions", async () => {
    launcher("0.0.424");
    Object.assign(machine, { unreadable: "EPERM", helper: { ok: false, stdout: "", stderr: NO_ACCESS() } });
    const { handOver: hand } = await import("../scripts/hand-over.mjs");
    assert.equal(hand("access"), false);
    assert.deepEqual(machine.runs.slice(-3), [handOver("access"), `open -R ${HELPER()}`,
        "open x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders"]);
    assert.deepEqual(errors.mock.calls, [ASKING, [`${NO_ACCESS()}\nTe he abierto ese ajuste. Antes de repetir, arrastra también «${NAME}», que te he `
        + "mostrado en el Finder, a Gestión de las apps, en la misma pantalla de Privacidad y seguridad, y actívala: sin ese permiso, macOS no "
        + "la deja parchear Discord."]]);
    assert.equal(process.exitCode, 1);
    Object.assign(machine, { runs: [], helper: { ok: true, stdout: "", stderr: "" } });
    assert.equal(hand("access"), true);
    assert.equal(machine.runs.at(-1), handOver("access"), "allowed, there is nothing to show");
    assert.deepEqual([logged.mock.calls.length, errors.mock.calls.slice(2)], [0, [ASKING]], "nor to say");
});

test("hand over: where the folder can be read, and inside the helper app, each process does its own work", async () => {
    launcher("0.0.424");
    const { handOver: hand } = await import("../scripts/hand-over.mjs");
    assert.equal(hand("inject"), null);
    machine.unreadable = "EPERM";
    insideHelper();
    assert.equal(hand("inject"), null);
    assert.deepEqual(machine.runs, []);
});

test("inject: a folder the helper app can't read either is neither patched nor restored, and it says how to allow it", async () => {
    launcher("0.0.424");
    machine.unreadable = "EPERM";
    insideHelper();
    throwingExit();
    const { patch } = await import("../scripts/inject.mjs");
    for (const command of ["install", "uninstall"]) {
        assert.throws(() => patch(command), { message: "exit 1" });
        assert.deepEqual(errors.mock.calls.at(-1), [NO_ACCESS()]);
    }
    assert.deepEqual(machine.runs, []);
});

const CHECK_BLOCKED = failure("El sistema no deja leer la carpeta de Discord, así que no puedo volver a poner el parche cuando Discord se actualice. "
    + "Ejecuta pnpm inject en tu terminal: te dirá qué permiso falta.");

test("repatch: with Discord's folder blocked, the scheduled check, and an apply by hand, run in the helper app", async () => {
    launcher("0.0.424");
    Object.assign(machine, { unreadable: "EPERM", helper: { ok: true, stdout: null, stderr: null } });
    for (const command of ["run", "apply"]) {
        vi.resetModules();
        await main(command);
        assert.equal(machine.runs.at(-1), handOver(command));
    }
    assert.deepEqual([logged.mock.calls, errors.mock.calls, process.exitCode], [[], [], undefined]);
    machine.helper = { ok: false, stdout: null, stderr: null };
    vi.resetModules();
    await main("run");
    assert.equal(process.exitCode, 1);
    assert.equal(machine.runs.at(-1), handOver("run"), "it failed there, and told the user there");
});

test("repatch: a helper app that ends without an answer fails the check, and a dialog says so", async () => {
    launcher("0.0.424");
    machine.unreadable = "EPERM";
    mkdirSync(dirname(ANSWER()), { recursive: true });
    writeFileSync(ANSWER(), JSON.stringify({ ok: true }));
    await assert.rejects(main("run"), { message: `«${NAME}» no ha podido terminar. Mira ${LOG()}.` }, "an older answer isn't this step's");
    assert.deepEqual(machine.runs.at(-1), failure(`La comprobación del parche de Discord ha fallado. Mira ${LOG()}.`));
});

/** Runs apply as the helper app started for a step does, and returns the answer it leaves. */
async function serve(step) {
    mkdirSync(dirname(ANSWER()), { recursive: true });
    vi.stubEnv("AGENT_CHAT_BRIDGE_STEP", step);
    insideHelper();
    machine.runs = [];
    vi.resetModules();
    await main("apply");
    assert.equal(process.env.AGENT_CHAT_BRIDGE_STEP, undefined, "so that an apply the step runs patches");
    return JSON.parse(readFileSync(ANSWER(), "utf8"));
}

/** What the helper app has written to the log, without the time each line starts with. */
const logSteps = () => logged.mock.calls.map(([line]) => {
    assert.match(line, /^\d{4}-\d\d-\d\dT[\d:.]+Z /);
    return line.slice(line.indexOf(" ") + 1);
});

test("repatch: the helper app runs the step it is started for, and leaves its answer and a trace in the log", async () => {
    launcher("0.0.424");
    machine.check = false;
    /** @type {[string, boolean][]} */
    const steps = [["inject", true], ["check-discord", false]];
    for (const [step, ok] of steps) {
        assert.deepEqual(await serve(step), { ok, stdout: "", stderr: "" }, "what it says is for whoever handed it over");
        assert.deepEqual(machine.runs, [`pnpm ${step}`]);
    }
    assert.deepEqual(logSteps(), ["inject: started", "inject: done", "check-discord: started", "check-discord: failed\n"]);
    for (const step of ["run", "apply"]) {
        assert.equal((await serve(step)).stdout, null, "what the check says goes to the log as it runs");
        assert.deepEqual(machine.runs, [`pnpm repatch ${step}`]);
    }
    assert.equal(logged.mock.calls.length, 4, "nothing of its own there");
    assert.deepEqual(await serve("access"), { ok: true, stdout: "", stderr: "" });
    machine.unreadable = "EPERM";
    assert.deepEqual(await serve("access"), { ok: false, stdout: "", stderr: NO_ACCESS() });
    assert.deepEqual(machine.runs, []);
    assert.deepEqual(logSteps().slice(4), ["access: started", "access: done", "access: started", `access: failed\n${NO_ACCESS()}`]);
    assert.deepEqual(readdirSync(dirname(ANSWER())).filter(name => name.endsWith(".new")), [], "the answer appears whole, at once");
});

test("repatch: a step that doesn't end in time is ended by the helper app, which answers so before whoever waits gives up", async () => {
    launcher("0.0.424");
    machine.slowCheck = true;
    const unfinished = `pnpm check-discord no ha terminado en 14 minutos, así que lo he parado. Mira ${LOG()}.`;
    assert.deepEqual(await serve("check-discord"), { ok: false, stdout: "first check passed\n", stderr: unfinished });
    assert.deepEqual(logSteps(), ["check-discord: started", `check-discord: failed\nfirst check passed\n${unfinished}`]);
    await serve("run");
    assert.deepEqual(machine.timeouts.slice(-2), [870_000, 259_170_000]);
});

test("repatch: a check that doesn't end in time isn't told as a patch that no longer fits, and is told once", async () => {
    machine.slowCheck = true;
    for (const told of [[failure("Discord se ha actualizado a 0.0.422 y ha perdido el parche, pero no he podido comprobar si encaja con su código: "
        + `pnpm check-discord no ha terminado a tiempo. Lo intentaré otra vez en una hora. Mira ${LOG()}.`)], []]) {
        machine.runs = [];
        vi.resetModules();
        await main("run");
        assert.deepEqual(machine.runs, ["git status --porcelain", "pnpm check-discord", ...told, DESCRIBE]);
        assert.deepEqual(logged.mock.calls.at(-1), ["check-discord ended: not done in 900000 ms"]);
    }
    Object.assign(machine, { slowCheck: false, check: false, runs: [] });
    vi.resetModules();
    await main("run");
    assert.ok(machine.runs.includes(NO_FIT("0.0.422")), "that it doesn't fit is news");
});

test("repatch: inside the helper app, the check patches Discord itself, without starting the app again", async () => {
    launcher("0.0.424");
    Object.assign(machine, { running: false, processes: started("0.0.424") });
    insideHelper();
    await main("run");
    assert.deepEqual(actions().slice(2), ["pnpm build", "pnpm inject", DONE.replace("0.0.422", "0.0.424"), DESCRIBE]);
});

test("repatch: with Discord's folder blocked, install keeps the helper app it already has, and uninstall forgets the block", async () => {
    launcher("0.0.424");
    Object.assign(machine, { unreadable: "EPERM", helper: { ok: true, stdout: "", stderr: "" } });
    (await import("../scripts/hand-over.mjs")).handOver("access");
    machine.runs = [];
    vi.resetModules();
    assert.equal(await main("install"), true);
    assert.equal(machine.runs.some(run => run.startsWith("osacompile")), false, "a new build would lose its permissions");
    assert.equal(logged.mock.calls.length, 1, "nor does it ask for them again");
    await main("uninstall");
    assert.deepEqual([HELPER(), NEEDS_HELPER()].filter(existsSync), []);
});

test("repatch: with Discord's folder blocked for the helper app too, the check says it once, and goes on by itself once it can read it", async () => {
    launcher("0.0.424");
    machine.unreadable = "EPERM";
    insideHelper();
    await main("run");
    assert.deepEqual(machine.runs, [CHECK_BLOCKED, DESCRIBE]);
    assert.deepEqual(logged.mock.calls, [["Discord's folder can't be read: the system denies it"]]);
    machine.runs = [];
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, [DESCRIBE], "told once, and it still looks for a release");
    Object.assign(machine, { unreadable: "", processes: started("0.0.424"), runs: [] });
    vi.resetModules();
    await main("run");
    assert.ok(machine.runs.includes("pnpm inject"));
    Object.assign(machine, { unreadable: "EPERM", runs: [] });
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, [CHECK_BLOCKED, DESCRIBE], "an access lost again is told again");
});

test("repatch: with Discord closed and its folder blocked for the helper, the failed patch is told once and Discord stays closed", async () => {
    launcher("0.0.424");
    Object.assign(machine, { unreadable: "EPERM", inject: false, running: false });
    insideHelper();
    for (const told of [1, 0]) {
        mkdirSync(dirname(KEEP_CLOSED()), { recursive: true });
        writeFileSync(KEEP_CLOSED(), "");
        machine.runs = [];
        vi.resetModules();
        await main("apply");
        assert.deepEqual(machine.runs.slice(0, 2), ["pnpm build", "pnpm inject"]);
        assert.equal(machine.runs.length, 2 + told);
        if (told) assert.match(machine.runs[2], /ha fallado pnpm inject\./);
    }
});

const LOG_WAITS = version => [`Discord ${version} lost the patch, and waits to start unpatched before it is patched`];
/** What a run does besides looking at what runs. */
const actions = () => machine.runs.filter(run => run !== PS && run !== "pgrep");
const PENDING = version => question(`Discord se ha actualizado a ${version} y ha perdido el parche de agent-chat-bridge, que encaja con el código nuevo. `
    + "¿Lo pongo? Discord se cerrará y se volverá a abrir dos veces en un par de minutos, porque la versión nueva tiene que arrancar una vez "
    + "sin el parche; si estás en una llamada, se cortará. Te avisaré al terminar. Si ahora no, lo haré cuando la versión nueva haya "
    + "arrancado y tengas Discord cerrado.");
const NO_FIT = version => failure(`Discord se ha actualizado a ${version} y el parche ya no encaja con su código, así que funciona sin los plugins. `
    + `Mira ${LOG()} y adapta mod/ (AGENTS.md, «When Discord updates»): cuando encaje, seguiré yo.`);

/** Discord running from 0.0.426, with or without the patch, after its updater has set up 0.0.427 (seen on 2026-12-14). */
function nextPending(patched) {
    launcher("0.0.426", "0.0.427");
    for (const file of patched ? ["app.asar", "_app.asar"] : ["app.asar"]) writeFileSync(join(appResources("0.0.426"), file), "");
    machine.processes = ["/usr/sbin/cfprefsd", ...started("0.0.426")];
    // Reopened, it moves to the newest version.
    machine.onOpen = () => void (machine.processes = started("0.0.427"));
}

test("repatch: under the launcher, a version that lost the patch waits, unseen, while Discord is closed or still runs patched", async () => {
    nextPending(true);
    await main("run");
    assert.deepEqual(actions(), [DESCRIBE], "patched");
    nextPending(false);
    Object.assign(machine, { processes: [], runs: [] });
    vi.resetModules();
    await main("run");
    assert.deepEqual(actions(), [DESCRIBE], "closed");
    assert.deepEqual(logged.mock.calls, [LOG_WAITS("0.0.427"), LOG_WAITS("0.0.427")]);
    assert.equal(existsSync(SEEN()), false);
});

test("repatch: under the launcher, a Discord already started into the new version is asked about and patched after one quit", async () => {
    launcher("0.0.427");
    machine.processes = started("0.0.427");
    await main("run");
    assert.deepEqual(actions(), ["git status --porcelain", "pnpm check-discord", DIALOG.replace("0.0.422", "0.0.427"), QUIT, `open ${HELPER()}`, DESCRIBE]);
    assert.equal(readFileSync(RAN_UNPATCHED(), "utf8"), appResources("0.0.427"), "so the patch after the quit is let through");
});

test("repatch: under the launcher, one yes takes an unpatched Discord with another version pending through its first start, the check and the patch", async () => {
    nextPending(false);
    await main("run");
    assert.deepEqual(actions(), ["git status --porcelain", "pnpm check-discord", PENDING("0.0.427"),
        QUIT, OPEN, "pnpm check-discord", QUIT, `open ${HELPER()}`, DESCRIBE]);
    assert.deepEqual(machine.sleeps, [30_000, 30_000], "the update settles, and then its first start");
});

test("repatch: under the launcher, a version that comes while the new one starts for the first time is started too, on the same yes", async () => {
    nextPending(false);
    let opened = 0;
    machine.onOpen = () => {
        opened++;
        machine.processes = started(opened === 1 ? "0.0.427" : "0.0.428");
    };
    machine.onSleep = () => void (opened === 1 && launcher("0.0.428"));
    await main("run");
    assert.deepEqual(actions().slice(2), [PENDING("0.0.427"), QUIT, OPEN, QUIT, OPEN, "pnpm check-discord", QUIT, `open ${HELPER()}`, DESCRIBE]);
    assert.equal(readFileSync(RAN_UNPATCHED(), "utf8"), appResources("0.0.428"));
});

test("repatch: under the launcher, a patch that doesn't fit the new version once started leaves Discord open without it, and says so once", async () => {
    nextPending(false);
    machine.onOpen = () => Object.assign(machine, { processes: started("0.0.427"), check: false });
    await main("run");
    assert.deepEqual(actions().slice(3), [QUIT, OPEN, "pnpm check-discord", NO_FIT("0.0.427"), DESCRIBE]);
    assert.equal(machine.running, true);
    Object.assign(machine, { processes: [], running: false, runs: [] });
    vi.resetModules();
    await main("run");
    assert.deepEqual(actions(), ["git status --porcelain", "pnpm check-discord", DESCRIBE], "checked again, told once");
});

test("repatch: under the launcher, a new version that never starts is not patched, and is not opened again when Discord is gone", async () => {
    const failed = failure("Discord 0.0.427 no ha llegado a arrancar, así que no le he puesto el parche. Ábrelo: cuando haya arrancado y lo tengas cerrado, lo haré.");
    nextPending(false);
    machine.onOpen = () => Object.assign(machine, { processes: [], running: false });
    await main("run");
    assert.deepEqual(actions().slice(3), [QUIT, OPEN, failed, DESCRIBE], "macOS ended it");
    assert.equal(machine.sleeps.filter(ms => ms === 1_000).length, 120);
    // Still the old version each time: three starts are the limit.
    nextPending(false);
    machine.onOpen = () => { };
    Object.assign(machine, { running: true, runs: [] });
    rmSync(state("repatch-asked-version"));
    vi.resetModules();
    await main("run");
    assert.deepEqual(actions().slice(3), [QUIT, OPEN, QUIT, OPEN, QUIT, OPEN, failed, DESCRIBE]);
});

test("repatch: under the launcher, a Discord that doesn't quit for that first start is left as it is", async () => {
    nextPending(false);
    machine.quits = false;
    await main("run");
    assert.deepEqual(actions().slice(3), [QUIT, STILL_RUNNING, DESCRIBE]);
});

test("repatch: under the launcher, a Discord restarted while the question is open is patched without another start", async () => {
    nextPending(false);
    machine.onDialog = () => void (machine.processes = started("0.0.427"));
    await main("run");
    assert.deepEqual(actions().slice(3), [QUIT, `open ${HELPER()}`, DESCRIBE]);
});

test("repatch: under the launcher, a Discord the user closes after that first start is patched, as it did start", async () => {
    nextPending(false);
    machine.onOpen = () => {
        machine.processes = started("0.0.427");
        machine.onSleep = () => void Object.assign(machine, { processes: [], running: false });
    };
    await main("run");
    assert.deepEqual(actions().slice(3), [QUIT, OPEN, "pnpm check-discord", `open ${HELPER()}`, DESCRIBE]);
});

test("os: each system has its module, and any other fails saying which ones work", async () => {
    const { systemFor } = await import("../scripts/os/index.mjs");
    assert.deepEqual(["darwin", "linux", "win32"].map(platform => typeof systemFor(platform).installAgent), Array(3).fill("function"));
    assert.throws(() => systemFor("freebsd"), { message: "Sistema no soportado: freebsd. agent-chat-bridge funciona en macOS, Windows y Linux." });
});

test("repatch: without Discord installed it only looks for a release", async () => {
    machine.installed = false;
    await main("run");
    assert.deepEqual(actions(), [DESCRIBE]);
    assert.deepEqual(logged.mock.calls, [["Discord is not installed"]]);
});

test("repatch: on a patched Discord it only notes the version, at once, and asks nothing", async () => {
    machine.patched = true;
    await main("run");
    assert.deepEqual(machine.runs, [DESCRIBE]);
    assert.deepEqual(machine.sleeps, []);
    assert.equal(readFileSync(SEEN(), "utf8"), "0.0.422");
});

test("repatch: an update that lost the patch waits for the app to settle, checks it, asks, and on yes quits Discord and opens the helper", async () => {
    await main("run");
    assert.deepEqual(machine.runs, [...UP_TO_QUESTION, ...PATCHED(), DESCRIBE]);
    assert.deepEqual(machine.sleeps, [30_000]);
    assert.deepEqual([...machine.cwds], [REPO]);
    // Only what the script reads is captured; the rest, pnpm's output included, goes to the log.
    assert.deepEqual(machine.piped, ["git", "osascript", "git"]);
    assert.equal(existsSync(SEEN()), false, "seen once patched, so a patch that fails is tried again");
    assert.deepEqual(logged.mock.calls, [["Discord 0.0.422 lost the patch"]]);
});

test("repatch: with Discord closed there is nothing to cut: it patches without asking, and leaves Discord closed", async () => {
    machine.running = false;
    await main("run");
    assert.deepEqual(machine.runs, [...UP_TO_QUESTION.slice(0, 3), "pgrep", "pgrep", "pgrep", `open ${HELPER()}`, DESCRIBE]);
    machine.runs = [];
    vi.resetModules();
    await main("apply");
    assert.deepEqual(machine.runs, ["pnpm build", "pnpm inject", DONE]);
    assert.equal(existsSync(KEEP_CLOSED()), false, "the next apply reopens it");
});

test("repatch: an open Discord reopens though an earlier check on a closed one never got to apply", async () => {
    machine.running = false;
    await main("run");
    assert.equal(existsSync(KEEP_CLOSED()), true);
    machine.running = true;
    vi.resetModules();
    await main("run");
    assert.equal(existsSync(KEEP_CLOSED()), false);
});

test("repatch: the helper's apply rebuilds, patches and reopens Discord, and says so", async () => {
    await main("apply");
    assert.deepEqual(machine.runs, ["pnpm build", "pnpm inject", OPEN, DONE]);
    assert.deepEqual(machine.piped, []);
    assert.equal(readFileSync(SEEN(), "utf8"), "0.0.422", "a patch removed by hand stays removed");
});

test("repatch: a failed build patches nothing, a failed patch says so and points to the permission, and Discord reopens either way", async () => {
    /** @type {[string, string[]][]} */
    const steps = [["build", ["pnpm build"]], ["inject", ["pnpm build", "pnpm inject"]]];
    for (const [step, expected] of steps) {
        Object.assign(machine, { build: true, inject: true, [step]: false, runs: [] });
        vi.resetModules();
        await main("apply");
        assert.deepEqual(machine.runs, [...expected, "open -a Discord", failure(
            `No se ha podido volver a parchear Discord: ha fallado pnpm ${step}. Mira ${LOG()}. Si dice EPERM, `
            + `activa «${NAME}» en Ajustes → Privacidad y seguridad → Gestión de las apps; si dice que macOS no deja leer la `
            + "carpeta de Discord, activa Discord para ella en Archivos y carpetas.")], step);
        assert.equal(existsSync(SEEN()), false, "so the check tries again");
    }
});

test("repatch: with Discord closed, a patch that keeps failing is tried on every check and told once", async () => {
    Object.assign(machine, { running: false, inject: false });
    const applied = [];
    for (let check = 0; check < 2; check++) {
        for (const command of ["run", "apply"]) {
            machine.runs = [];
            vi.resetModules();
            await main(command);
        }
        applied.push(machine.runs.length);
    }
    assert.deepEqual(applied, [3, 2], "build, inject and, the first time, the dialog");
});

test("repatch: a patch that fails after the user's yes is told every time, as they wait for it", async () => {
    machine.inject = false;
    for (let time = 0; time < 2; time++) {
        machine.runs = [];
        vi.resetModules();
        await main("apply");
        assert.match(machine.runs.at(-1), /ha fallado pnpm inject/, `time ${time + 1}`);
    }
});

test("repatch: an apply that fails tells the user in a dialog and fails with the cause", async () => {
    machine.version = "";
    await assert.rejects(main("apply"), { code: "ENOENT" });
    assert.deepEqual(machine.runs.at(-1), failure(`La comprobación del parche de Discord ha fallado. Mira ${LOG()}.`));
});

test("repatch: on «Ahora no», or a dialog that can't show, it touches nothing, logs why and doesn't ask about that version again", async () => {
    machine.answer = false;
    await main("run");
    assert.deepEqual(machine.runs, [...UP_TO_QUESTION, DESCRIBE]);
    assert.deepEqual(logged.mock.calls.at(-1), ["Declined: execution error: User canceled. (-128)"]);
    machine.runs = [];
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, ["pgrep", DESCRIBE]);
});

test("repatch: after «Ahora no», it patches once Discord is closed, and asks nothing if Discord opens meanwhile", async () => {
    machine.answer = false;
    await main("run");
    Object.assign(machine, { running: false, runs: [], onCheck: () => void (machine.running = true) });
    vi.resetModules();
    await main("run");
    assert.deepEqual(actions(), ["git status --porcelain", "pnpm check-discord", DESCRIBE], "opened during the check");
    Object.assign(machine, { running: false, runs: [], onCheck: () => { } });
    vi.resetModules();
    await main("run");
    assert.deepEqual(actions(), ["git status --porcelain", "pnpm check-discord", `open ${HELPER()}`, DESCRIBE]);
});

test("repatch: a patch removed by hand from a version it has seen patched stays removed, with Discord open or closed", async () => {
    machine.patched = true;
    await main("run");
    for (const running of [true, false]) {
        Object.assign(machine, { patched: false, running, runs: [] });
        vi.resetModules();
        await main("run");
        assert.deepEqual(machine.runs, [DESCRIBE]);
    }
});

test("repatch: a new version after a seen one asks again", async () => {
    await main("run");
    Object.assign(machine, { version: "0.0.423", running: true, runs: [] });
    vi.resetModules();
    await main("run");
    assert.equal(machine.runs[3], DIALOG.replace("0.0.422", "0.0.423"));
});

test("repatch: a Discord patched by hand while the check runs is left alone, and asks nothing unless it already has", async () => {
    const patch = () => void (machine.patched = true);
    /** @type {[string, string[]][]} */
    const moments = [["onSleep", []], ["onCheck", UP_TO_QUESTION.slice(0, 2)], ["onDialog", UP_TO_QUESTION]];
    for (const [moment, runs] of moments) {
        Object.assign(machine, { patched: false, runs: [], onSleep: () => { }, onCheck: () => { }, [moment]: patch });
        rmSync(SEEN(), { force: true });
        vi.resetModules();
        await main("run");
        assert.deepEqual(machine.runs, [...runs, DESCRIBE], moment);
    }
});

test("repatch: with uncommitted changes it doesn't check or ask, says once that it waits for them, and goes on when they are committed", async () => {
    machine.dirty = " M mod/src/main.ts\n";
    await main("run");
    assert.deepEqual(machine.runs, ["git status --porcelain", failure("Discord se ha actualizado a 0.0.422 y ha perdido el parche, pero el repo "
        + "tiene cambios sin commit. Cuando no los tenga, seguiré yo."), DESCRIBE]);
    machine.runs = [];
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, ["git status --porcelain", DESCRIBE]);
    Object.assign(machine, { dirty: "", runs: [] });
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs.slice(0, 4), UP_TO_QUESTION);
});

test("repatch: when pnpm check-discord fails it doesn't ask, says once where to look, and goes on when it passes", async () => {
    machine.check = false;
    await main("run");
    assert.deepEqual(machine.runs.slice(2), [NO_FIT("0.0.422"), DESCRIBE]);
    machine.runs = [];
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs.slice(2), [DESCRIBE]);
    Object.assign(machine, { check: true, runs: [] });
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs.slice(0, 4), UP_TO_QUESTION);
});

test("repatch: a Discord that doesn't quit in 30 s is left unpatched, and a dialog says so", async () => {
    machine.quits = false;
    await main("run");
    const after = machine.runs.slice(UP_TO_QUESTION.length);
    assert.deepEqual(after.slice(-2), [STILL_RUNNING, DESCRIBE]);
    assert.equal(after.filter(run => run === "pgrep").length, 33);
    assert.deepEqual(machine.sleeps, [30_000, ...Array(30).fill(1_000)]);
});

test("repatch: a run that fails tells the user in a dialog and fails with the cause", async () => {
    machine.version = "";
    await assert.rejects(main("run"), { code: "ENOENT" });
    assert.deepEqual(machine.runs.at(-1), failure(`La comprobación del parche de Discord ha fallado. Mira ${LOG()}.`));
    assert.equal(existsSync(SEEN()), false);
});

test("repatch: a failure whose dialog doesn't show is a notification instead, and the log says why", async () => {
    Object.assign(machine, { check: false, answer: false });
    await main("run");
    assert.deepEqual(machine.runs.slice(2), [NO_FIT("0.0.422"), NO_FIT("0.0.422").replace("display dialog", "display notification")
        .replace(/ buttons .*/, ""), DESCRIBE]);
    assert.deepEqual(logged.mock.calls.at(-1), ["Dialog not shown or closed: execution error: User canceled. (-128)"]);
});

test("repatch: a command that isn't installed fails the run", async () => {
    machine.missing = "git";
    await assert.rejects(main("run"), { message: "spawnSync git ENOENT" });
});

test("repatch: a pgrep that fails for another reason than finding no Discord fails the run", async () => {
    Object.assign(machine, { running: false, pgrepStatus: 2 });
    await assert.rejects(main("run"), { message: "pgrep" });
    machine.pgrepStatus = undefined;
    vi.resetModules();
    rmSync(SEEN(), { force: true });
    await assert.rejects(main("run"), { message: "pgrep" });
});

test("repatch: without pgrep, as on a minimal Linux, it fails saying what to install; another failure to start it, as it is", async () => {
    machine.pgrepMissing = "ENOENT";
    await assert.rejects(main("run"), {
        message: "Falta pgrep, que dice si Discord está abierto: instálalo (en Debian y Ubuntu, el paquete procps) y repite."
    });
    machine.pgrepMissing = "EACCES";
    vi.resetModules();
    rmSync(SEEN(), { force: true });
    await assert.rejects(main("run"), { message: "spawnSync pgrep EACCES" });
});

/** A clone installed at v0.2.2, its Discord patched, and the runs of its check up to the release's dialog. */
const AT_RELEASE = { patched: true, at: "v0.2.2", remote: ["v0.2.1", "v0.2.2", "v0.3.0", "v0.10.0", "v0.11", "v1.0.0-beta"], notes: "Tested with Discord 0.0.423.\n\n### Fixed\n- A hang." };
const UPDATE_DIALOG = notes => `osascript -e display dialog ${JSON.stringify("Hay una versión nueva de agent-chat-bridge: 0.10.0 (tienes la 0.2.2)."
    + `\n\n${notes}\n\n¿La instalo? Discord se cerrará y se volverá a abrir; si estás en una llamada, se cortará.`)} with title "agent-chat-bridge"`
    + ' buttons {"Ahora no", "Instalar"} default button "Instalar" cancel button "Ahora no" with icon caution';
const UP_TO_UPDATE = [DESCRIBE, "git status --porcelain", "git ls-remote --tags --refs origin v*",
    "git fetch --no-tags origin refs/tags/v0.10.0:refs/tags/v0.10.0", "git tag --list --format=%(contents:body) v0.10.0",
    UPDATE_DIALOG("Tested with Discord 0.0.423.\n\nFixed:\n• A hang.")];
const SET_UP = ["pnpm install --frozen-lockfile", "pnpm bootstrap"];

test("update: a clone at a release offers the newest release with its notes, and on yes installs it and reloads Discord", async () => {
    Object.assign(machine, AT_RELEASE);
    await main("run");
    assert.deepEqual(machine.runs, [...UP_TO_UPDATE, "git checkout --quiet v0.10.0", ...SET_UP,
        ...PATCHED()]);
    assert.deepEqual(logged.mock.calls, [["Updating v0.2.2 to v0.10.0"]]);
});

test("update: a Discord that doesn't quit keeps the old patch, and a dialog says how to finish", async () => {
    Object.assign(machine, AT_RELEASE, { quits: false });
    await main("run");
    assert.equal(machine.runs.at(-1), failure("La versión nueva de agent-chat-bridge está instalada, pero Discord no se ha cerrado y sigue con la "
        + "anterior. Ciérralo y ejecuta pnpm repatch apply."));
});

test("update: with Discord's folder blocked, a clone's new release is installed and the user told to patch Discord with it", async () => {
    launcher("0.0.424");
    Object.assign(machine, { unreadable: "EPERM", at: "v0.2.0", remote: ["v0.3.0"] });
    insideHelper();
    await main("run");
    assert.equal(machine.at, "v0.3.0");
    assert.match(machine.runs.at(-1), /falta ponerla en Discord: ciérralo y ejecuta pnpm inject en tu terminal\./);
});

test("update: each release is offered once, so a declined one stays quiet", async () => {
    Object.assign(machine, AT_RELEASE, { answer: false });
    await main("run");
    assert.deepEqual(machine.runs, UP_TO_UPDATE);
    Object.assign(machine, { runs: [] });
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, UP_TO_UPDATE.slice(0, 3));
});

test("update: a newer release after a declined one is offered", async () => {
    Object.assign(machine, AT_RELEASE, { answer: false });
    await main("run");
    Object.assign(machine, { remote: ["v0.10.1"], runs: [] });
    vi.resetModules();
    await main("run");
    assert.equal(machine.runs[3], "git fetch --no-tags origin refs/tags/v0.10.1:refs/tags/v0.10.1");
});

test("update: versions compare part by part as numbers, and only whole vX.Y.Z tags are releases", async () => {
    /** @type {[string[], string][]} */
    const cases = [[["v0.2.9", "v0.2.10"], "v0.2.10"], [["v9.9.9", "v10.0.0"], "v10.0.0"], [["v0.3.0", "xv9.0.0", "v9.0.0x"], "v0.3.0"]];
    for (const [remote, newest] of cases) {
        Object.assign(machine, AT_RELEASE, { remote, answer: false, runs: [] });
        rmSync(join(machine.home, "Library", "Application Support", "agent-chat-bridge", "update-seen-release"), { force: true });
        vi.resetModules();
        await main("run");
        assert.equal(machine.runs[3], `git fetch --no-tags origin refs/tags/${newest}:refs/tags/${newest}`, remote.join(" "));
    }
});

test("update: with no newer release, or none listed, it fetches and asks nothing", async () => {
    for (const remote of [["v0.2.1", "v0.2.2"], ["v0.1.9"], []]) {
        Object.assign(machine, AT_RELEASE, { remote, runs: [] });
        vi.resetModules();
        await main("run");
        assert.deepEqual(machine.runs, UP_TO_UPDATE.slice(0, 3), remote.join(" "));
    }
});

test("update: offline it only notes in the log that releases weren't checked", async () => {
    Object.assign(machine, AT_RELEASE, { remote: null });
    await main("run");
    assert.deepEqual(machine.runs, UP_TO_UPDATE.slice(0, 3));
    assert.deepEqual(logged.mock.calls, [["Releases not checked: fatal: unable to access"]]);
});

test("update: a remote that stops answering ends the check within a minute, so the next one can run", async () => {
    Object.assign(machine, AT_RELEASE, { hangs: ["ls-remote"] });
    await main("run");
    assert.deepEqual(machine.runs, UP_TO_UPDATE.slice(0, 3));
    assert.deepEqual(logged.mock.calls, [["Releases not checked: git ended: no answer in 60000 ms"]]);
    Object.assign(machine, AT_RELEASE, { hangs: ["fetch"], runs: [] });
    vi.resetModules();
    await assert.rejects(main("run"), { message: "git failed: git ended: no answer in 60000 ms" });
    assert.deepEqual(machine.runs.at(-1), failure(`La comprobación del parche de Discord ha fallado. Mira ${LOG()}.`));
});

test("update: a clone with local changes, at a tag that isn't a release, or off any tag is never updated", async () => {
    /** @type {[string, string][]} */
    const clones = [["v0.2.2", " M README.md\n"], ["v0.2", ""], ["", ""]];
    for (const [at, dirty] of clones) {
        Object.assign(machine, AT_RELEASE, { at, dirty, runs: [] });
        vi.resetModules();
        await main("run");
        assert.deepEqual(machine.runs, [DESCRIBE, ...at === "v0.2.2" ? ["git status --porcelain"] : []], at);
    }
});

test("update: a failed install or setup goes back to the release it was at, sets it up again, and says so", async () => {
    const failed = failure(`No se ha podido instalar la versión 0.10.0: ha fallado su instalación. Sigues con la 0.2.2. Mira ${LOG()}.`);
    /** @type {[string, string[]][]} */
    const steps = [["install", ["pnpm install --frozen-lockfile"]], ["setup", SET_UP]];
    for (const [step, tried] of steps) {
        Object.assign(machine, AT_RELEASE, { install: true, setup: true, [step]: false, runs: [] });
        rmSync(join(machine.home, "Library", "Application Support", "agent-chat-bridge", "update-seen-release"), { force: true });
        vi.resetModules();
        await main("run");
        assert.deepEqual(machine.runs.slice(UP_TO_UPDATE.length), ["git checkout --quiet v0.10.0", ...tried,
            "git checkout --quiet v0.2.2", ...tried, failed], step);
        assert.equal(machine.at, "v0.2.2");
    }
});

test("update: the notes show without the changelog's Markdown", async () => {
    Object.assign(machine, AT_RELEASE, { answer: false, notes: "Tested with Discord 0.0.422.\n\n### Added\n"
        + "- `pnpm repatch install`: after a Discord update removes the patch, a dialog\n  offers to re-patch it.\n- Another - not a ### heading." });
    await main("run");
    assert.equal(machine.runs.at(-1), UPDATE_DIALOG("Tested with Discord 0.0.422.\n\nAdded:\n"
        + "• pnpm repatch install: after a Discord update removes the patch, a dialog offers to re-patch it.\n• Another - not a ### heading."));
});

test("update: long notes are cut to what a dialog shows", async () => {
    Object.assign(machine, AT_RELEASE, { notes: "a".repeat(801), answer: false });
    await main("run");
    assert.equal(machine.runs.at(-1), UPDATE_DIALOG(`${"a".repeat(800)}…`));
    Object.assign(machine, { notes: "a".repeat(800), runs: [] });
    rmSync(join(machine.home, "Library", "Application Support", "agent-chat-bridge", "update-seen-release"));
    vi.resetModules();
    await main("run");
    assert.equal(machine.runs.at(-1), UPDATE_DIALOG("a".repeat(800)));
});

/** What the helper's AppleScript runs: the script beside it, which each install rewrites. */
const HELPER_SOURCE = () => `do shell script ${JSON.stringify(`/bin/sh '${APPLY()}'`)}`;
/** What a first install runs to build the helper, under the name the App Management list shows. */
const BUILD_HELPER = () => {
    const info = join(HELPER(), "Contents", "Info.plist");
    return [
        `osacompile -o ${HELPER()} -e ${HELPER_SOURCE()}`,
        `plutil -replace CFBundleExecutable -string ${NAME} ${info}`,
        `plutil -replace CFBundleName -string ${NAME} ${info}`,
        `plutil -replace CFBundleIdentifier -string local.agent-chat-bridge.repatch.helper ${info}`,
        `plutil -replace LSUIElement -bool true ${info}`,
        `codesign --force --sign - ${HELPER()}`
    ];
};

test("repatch: a first install builds the helper, writes and loads the LaunchAgent, and shows where to grant the permission", async () => {
    assert.equal(await main("install"), true, "the check is scheduled");
    assert.deepEqual(machine.runs, [
        "launchctl print gui/501/local.agent-chat-bridge.repatch", ...BUILD_HELPER(),
        `launchctl bootstrap gui/501 ${PLIST()}`, `open -R ${HELPER()}`, SETTINGS
    ]);
    assert.equal(existsSync(join(HELPER(), "Contents", "MacOS", NAME)), true);
    assert.equal(existsSync(join(HELPER(), "Contents", "MacOS", "applet")), false);
    assert.deepEqual(logged.mock.calls, [
        ["Instalado: al actualizarse Discord, se volverá a parchear, y si está abierto se te preguntará antes. Al salir una "
            + `versión nueva de agent-chat-bridge, se te preguntará si instalarla. El registro está en ${LOG()}.`],
        [`Falta un paso: arrastra «${NAME}», que te he mostrado en el Finder, a Ajustes → Privacidad y seguridad → `
            + "Gestión de las apps, que te he abierto, y actívala. Sin ese permiso, macOS no la deja parchear Discord."]
    ]);
});

test("repatch: a new install keeps a helper with the same AppleScript, so it keeps its permission, and rebuilds a different one", async () => {
    await main("install");
    Object.assign(machine, { runs: [], loaded: true });
    vi.resetModules();
    await main("install");
    assert.deepEqual(machine.runs, [
        "launchctl print gui/501/local.agent-chat-bridge.repatch", `launchctl bootout gui/501 ${PLIST()}`,
        `osadecompile ${join(HELPER(), "Contents", "Resources", "Scripts", "main.scpt")}`, `launchctl bootstrap gui/501 ${PLIST()}`
    ]);
    assert.equal(logged.mock.calls.length, 3);
    writeFileSync(join(HELPER(), "Contents", "Resources", "Scripts", "main.scpt"), "do shell script \"true\"");
    Object.assign(machine, { runs: [], loaded: false });
    vi.resetModules();
    await main("install");
    assert.deepEqual(machine.runs.slice(2, 8), BUILD_HELPER());
});

test("repatch: the helper's and the LaunchAgent's scripts run apply and run from the repo, with the install's PATH, into the log", async () => {
    const saved = process.env.PATH;
    try {
        process.env.PATH = "/it's/bin:/usr/bin";
        await main("install");
        /** @type {[string, string][]} */
        const scripts = [[APPLY(), "apply"], [RUN(), "run"]];
        for (const [file, command] of scripts) {
            assert.equal(readFileSync(file, "utf8"), `cd '${REPO}' && PATH='/it'\\''s/bin:/usr/bin' exec 'node' `
                + `'--disable-warning=MODULE_TYPELESS_PACKAGE_JSON' '${fileURLToPath(new URL("../scripts/repatch.mjs", import.meta.url))}' '${command}' >> '${LOG()}' 2>&1\n`);
        }
        delete process.env.PATH;
        vi.resetModules();
        await main("install");
        assert.match(readFileSync(RUN(), "utf8"), / PATH='' exec /);
    } finally {
        process.env.PATH = saved;
    }
});

test("repatch: install writes the LaunchAgent that runs the check at login, when Discord changes and hourly", async () => {
    await main("install");
    assert.deepEqual(machine.piped, ["launchctl", "osacompile", "plutil", "plutil", "plutil", "plutil", "codesign"]);
    assert.equal(readFileSync(PLIST(), "utf8"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>local.agent-chat-bridge.repatch</string>
    <key>ProgramArguments</key>
    <array><string>/bin/sh</string><string>${RUN()}</string></array>
    <key>WorkingDirectory</key><string>${REPO}</string>
    <key>WatchPaths</key>
    <array><string>/Applications</string><string>/Applications/Discord.app/Contents/Resources</string><string>${dirname(APP_STATE())}</string><string>${APP_STATE()}</string></array>
    <key>RunAtLoad</key><true/>
    <key>StartInterval</key><integer>3600</integer>
    <key>StandardOutPath</key><string>${LOG()}</string>
    <key>StandardErrorPath</key><string>${LOG()}</string>
</dict>
</plist>
`);
});

test("repatch: the LaunchAgent escapes what XML would read as markup", async () => {
    rmSync(machine.home, { recursive: true, force: true });
    // Windows allows no `<` in a file's name.
    const lt = platform === "win32" ? ["", ""] : ["<", "&lt;"];
    machine.home = mkdtempSync(join(tmpdir(), `repatch-a&b${lt[0]}c-`));
    await main("install");
    assert.match(readFileSync(PLIST(), "utf8"), new RegExp(`<string>[^<]*repatch-a&amp;b${lt[1]}c-[^<]*repatch-run\\.sh</string>`));
});

test("repatch: install fails, saying why, without Discord installed", async () => {
    machine.installed = false;
    await assert.rejects(main("install"), { message: /^No encuentro Discord instalado/ });
    assert.deepEqual(machine.runs, []);
});

/** What the user reads when the check can't be scheduled, for `reason`, from a clone. */
const NOT_SCHEDULED = reason => `No se ha podido programar la comprobación periódica: ${reason}\nSin ella, cada vez que `
    + "Discord se actualice perderá el parche, y con él los plugins, hasta que lo cierres y ejecutes pnpm inject; y no se "
    + "te ofrecerán las versiones nuevas de agent-chat-bridge (README, «Update»). Cuando se pueda, repite pnpm repatch install.";

test("repatch: when launchctl can't load the agent or unload the old one, install says what that costs, and fails", async () => {
    machine.bootstrap = false;
    assert.equal(await main("install"), false);
    assert.deepEqual([errors.mock.calls, process.exitCode], [[[NOT_SCHEDULED(`launchctl couldn't load ${PLIST()}`)]], 1]);
    Object.assign(machine, { bootstrap: true, loaded: true, bootout: false });
    vi.resetModules();
    await main("install");
    assert.deepEqual(errors.mock.calls.at(-1), [NOT_SCHEDULED("launchctl couldn't unload local.agent-chat-bridge.repatch")]);
    assert.deepEqual(logged.mock.calls, [], "nor does it say it is installed");
});

test("repatch: a scheduler that may be blocked adds the system's hint to what install says", async () => {
    vi.doMock("../scripts/os/index.mjs", async () => {
        const darwin = await import("../scripts/os/darwin.mjs");
        return { system: { ...darwin, schedulerHint: "Algo puede bloquearlo.", installAgent: () => {
            throw new Error("schtasks couldn't create it: Access is denied.");
        } } };
    });
    await main("install");
    assert.deepEqual(errors.mock.calls, [[NOT_SCHEDULED("schtasks couldn't create it: Access is denied.")
        .replace("\n", "\nAlgo puede bloquearlo.\n")]]);
    vi.doUnmock("../scripts/os/index.mjs");
});

test("repatch: uninstall unloads a loaded agent and removes it, the helper and its script", async () => {
    await main("install");
    for (const loaded of [true, false]) {
        Object.assign(machine, { loaded, runs: [] });
        vi.resetModules();
        await main("uninstall");
        assert.deepEqual(machine.runs, [
            "launchctl print gui/501/local.agent-chat-bridge.repatch", ...loaded ? [`launchctl bootout gui/501 ${PLIST()}`] : []
        ]);
        assert.deepEqual([PLIST(), HELPER(), APPLY(), RUN()].filter(existsSync), []);
    }
    assert.deepEqual(logged.mock.calls.slice(-2), [
        ["Desinstalado: Discord ya no se vuelve a parchear tras actualizarse."], [`Quita «${NAME}» de Gestión de las apps y, si está, de Archivos y carpetas.`]]);
});

test("repatch: uninstall needs no Discord installed", async () => {
    await main("install");
    machine.installed = false;
    vi.resetModules();
    await main("uninstall");
    assert.deepEqual([PLIST(), HELPER(), APPLY(), RUN()].filter(existsSync), []);
});

test("repatch: a failure's notice adds the system's permission hint only where it has one", async () => {
    vi.doMock("../scripts/os/index.mjs", async () => {
        const darwin = await import("../scripts/os/darwin.mjs");
        return { system: { ...darwin, permissionHint: "" } };
    });
    machine.build = false;
    await main("apply");
    assert.equal(machine.runs.at(-1), failure(`No se ha podido volver a parchear Discord: ha fallado pnpm build. Mira ${LOG()}.`));
    vi.doUnmock("../scripts/os/index.mjs");
});

/** A system that keeps what is written into `hidden` where Discord doesn't see it, as Windows does in a packaged app. */
const redirecting = (/** @type {(dir: string) => boolean} */ hidden) => vi.doMock("../scripts/os/index.mjs", async () => {
    const darwin = await import("../scripts/os/darwin.mjs");
    return { system: { ...darwin, redirected: dir => hidden(dir) ? `copia privada de ${dir}` : null } };
});

test("repatch: install refuses an app folder the scheduler wouldn't see, saying why, and schedules nothing", async () => {
    redirecting(dir => dir === STATE_DIR());
    await assert.rejects(main("install"), { message: `copia privada de ${STATE_DIR()}` });
    assert.deepEqual([PLIST(), RUN()].filter(existsSync), []);
    vi.doUnmock("../scripts/os/index.mjs");
});

test("inject: it refuses to patch when Discord wouldn't see the patch's files or the loader, and changes nothing", async () => {
    vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${code}`);
    });
    // A built patch, which CI doesn't build.
    const main = join(machine.home, "dist", "main.js");
    mkdirSync(dirname(main), { recursive: true });
    writeFileSync(main, "");
    const resources = "/Applications/Discord.app/Contents/Resources";
    for (const hidden of [dirname(main), resources]) {
        Object.assign(machine, { running: false, patched: false });
        vi.resetModules();
        vi.doMock("../scripts/bundle.mjs", async original => ({ ...(/** @type {any} */ (await original())), modMain: () => main }));
        redirecting(dir => dir === hidden);
        const { patch } = await import("../scripts/inject.mjs");
        assert.throws(() => patch("install"), { message: "exit 1" });
        assert.deepEqual(errors.mock.calls.at(-1), [`copia privada de ${hidden}`]);
        assert.deepEqual(readdirSync(dirname(main)), ["main.js"]);
        vi.doUnmock("../scripts/os/index.mjs");
        vi.doUnmock("../scripts/bundle.mjs");
    }
});

test("repatch: any other command prints the usage and fails", async () => {
    for (const command of [undefined, "inject"]) {
        await main(command);
        assert.equal(process.exitCode, 2);
    }
    assert.deepEqual(errors.mock.calls, Array(2).fill(["Uso: node scripts/repatch.mjs install|uninstall|run|apply"]));
    assert.deepEqual(machine.runs, []);
});

/**
 * The release's executable: no clone, the files it carries, as node:sea hands them, and the executable itself, a file
 * in the temporary HOME, never the Node that runs the tests.
 */
const NODE = process.execPath;
const asExecutable = () => {
    vi.doMock("node:sea", () => ({
        isSea: () => true,
        getAsset: (key, encoding) => key === "files.json" ? JSON.stringify(["mod/dist/main.js"]) : encoding ? "" : new TextEncoder().encode(`// ${key}`).buffer
    }));
    const path = join(machine.home, "agent-chat-bridge");
    writeFileSync(path, "old");
    Object.defineProperty(process, "execPath", { value: path });
    return path;
};
afterEach(() => {
    vi.doUnmock("node:sea");
    Object.defineProperty(process, "execPath", { value: NODE });
});
const EXE = () => join(machine.home, "agent-chat-bridge");
const STATE_DIR = () => join(machine.home, "Library", "Application Support", "agent-chat-bridge");

test("repatch, executable: a check it can't schedule names the executable's commands", async () => {
    asExecutable();
    machine.bootstrap = false;
    await main("install");
    assert.match(errors.mock.calls[0]?.[0], /ejecutes agent-chat-bridge inject;.* repite agent-chat-bridge install\.$/);
});

test("repatch, executable: an update that lost the patch is checked by its own command, with no clone to look at, and asks", async () => {
    asExecutable();
    await main("run");
    assert.deepEqual(machine.runs, [`${EXE()} check-discord`, ...UP_TO_QUESTION.slice(2), ...PATCHED()]);
    assert.deepEqual([...machine.cwds], [undefined], "it runs from no clone");
});

test("repatch, executable: a failed check says a new release will adapt the patch", async () => {
    asExecutable();
    machine.check = false;
    await main("run");
    assert.deepEqual(machine.runs.at(-1), failure("Discord se ha actualizado a 0.0.422 y el parche ya no encaja con su código, así que funciona sin los plugins. "
        + "Una versión nueva de agent-chat-bridge lo adaptará, y se te ofrecerá aquí."));
});

test("repatch, executable: apply unpacks the files it carries, patches with its own command and reopens Discord", async () => {
    asExecutable();
    await main("apply");
    assert.deepEqual(machine.runs, [`${EXE()} inject`, "open -a Discord", DONE]);
    assert.equal(readFileSync(join(STATE_DIR(), "mod", "dist", "main.js"), "utf8"), "// mod/dist/main.js");
    machine.inject = false;
    machine.runs = [];
    vi.resetModules();
    await main("apply");
    assert.match(machine.runs.at(-1), /ha fallado agent-chat-bridge inject\./);
});

test("repatch, executable: where Dictation was installed, apply installs its packages again, and a failure says which step", async () => {
    asExecutable();
    const worker = join(STATE_DIR(), "dictation", "worker");
    mkdirSync(worker, { recursive: true });
    await main("apply");
    assert.equal(machine.runs[0], `${EXE()} inject`, "the worker's files without its packages: Dictation was never installed");
    mkdirSync(join(worker, ".venv"));
    Object.assign(machine, { runs: [] });
    vi.resetModules();
    await main("apply");
    assert.deepEqual(machine.runs, [`setUpDictation ${join(STATE_DIR(), "tools", "uv")} ${worker} false`, `${EXE()} inject`, "open -a Discord", DONE]);
    Object.assign(machine, { sync: 1, runs: [] });
    vi.resetModules();
    await main("apply");
    assert.equal(machine.runs.length, 3, "no patch after a failed install");
    assert.match(machine.runs.at(-1), /ha fallado agent-chat-bridge install --dictation\./);
});

test("repatch, executable: the scripts run its repatch command, and the LaunchAgent has no clone to start in", async () => {
    asExecutable();
    await main("install");
    assert.match(readFileSync(RUN(), "utf8"), new RegExp(`^PATH='[^']*' exec '${EXE().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}' 'repatch' 'run' >> `));
    assert.match(readFileSync(PLIST(), "utf8"), /repatch-run\.sh<\/string><\/array>\n {4}<key>WatchPaths<\/key>/);
    await main("nada");
    assert.deepEqual(errors.mock.calls.at(-1), ["Uso: agent-chat-bridge repatch install|uninstall|run|apply"]);
});

/** A release on GitHub with this system's executable, signed by the test's release key unless `signedBy` says otherwise. */
async function publish(tag, bytes = "new", { platform: os = "darwin", signedBy = machine.keys } = {}) {
    const { executableName } = await import("../scripts/bundle.mjs");
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const name = executableName(os, process.arch);
    const key = signedBy ?? generateKeyPairSync("ed25519");
    machine.files = { [`https://gh/${name}`]: new TextEncoder().encode(bytes), [`https://gh/${name}.sig`]: sign(null, Buffer.from(bytes), key.privateKey) };
    machine.release = { tag, notes: "### Added\n- `x`, nuevo.", files: { [name]: `https://gh/${name}`, [`${name}.sig`]: `https://gh/${name}.sig` } };
    return name;
}
const CURRENT = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const UPDATE = tag => `Hay una versión nueva de agent-chat-bridge: ${tag.slice(1)} (tienes la ${CURRENT}).\n\nAdded:\n• x, nuevo.\n\n`
    + "¿La instalo? Discord se cerrará y se volverá a abrir; si estás en una llamada, se cortará.";
const updateDialog = tag => `osascript -e display dialog ${JSON.stringify(UPDATE(tag))} with title "agent-chat-bridge" buttons {"Ahora no", "Instalar"}`
    + ' default button "Instalar" cancel button "Ahora no" with icon caution';

test("update, executable: a newer release is offered once with its notes; on yes its signed executable replaces this one and Discord reloads", async () => {
    const exe = asExecutable();
    machine.patched = true;
    // Before the patch's module loads its key, so the release can be signed with it.
    await import("../scripts/release-key.mjs");
    await publish("v99.0.0");
    await main("run");
    assert.deepEqual(machine.runs, [updateDialog("v99.0.0"), ...PATCHED()]);
    assert.equal(readFileSync(exe, "utf8"), "new");
    assert.deepEqual([`${exe}.new`, `${exe}.old`].filter(existsSync), [], "outside Windows the rename replaces it, leaving nothing");
    assert.equal(machine.downloads.length, 2);
    assert.deepEqual(logged.mock.calls.at(-1), [`Updating v${CURRENT} to v99.0.0`]);
    if (platform !== "win32") assert.equal(statSync(exe).mode & 0o777, 0o755, "the new executable can run");
    machine.runs = [];
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, [], "each release is offered once");
});

test("update, executable: with Discord's folder blocked, a release is still offered and installed, and the user told how to finish", async () => {
    const exe = asExecutable();
    launcher("0.0.424");
    machine.unreadable = "EPERM";
    insideHelper();
    await import("../scripts/release-key.mjs");
    await publish("v99.0.0");
    await main("run");
    const offer = updateDialog("v99.0.0").replace("Discord se cerrará y se volverá a abrir; si estás en una llamada, se cortará.",
        "Luego tendrás que terminar tú con un comando, que te diré, porque el sistema no deja que la comprobación lea la carpeta de Discord.");
    assert.deepEqual(machine.runs, [CHECK_BLOCKED.replace("pnpm inject", "agent-chat-bridge inject"), offer,
        failure("La versión nueva de agent-chat-bridge está instalada, pero el sistema no deja que la comprobación lea la carpeta de Discord, así "
            + "que falta ponerla en Discord: ciérralo y ejecuta agent-chat-bridge install en tu terminal.")]);
    assert.equal(readFileSync(exe, "utf8"), "new");
});

test("update, executable: declined, nothing is downloaded; a release that isn't newer, isn't one, or lacks this system's executable asks nothing", async () => {
    asExecutable();
    machine.patched = true;
    await import("../scripts/release-key.mjs");
    machine.answer = false;
    await publish("v99.0.0");
    await main("run");
    assert.deepEqual([machine.runs, machine.downloads], [[updateDialog("v99.0.0")], []]);
    for (const tag of [`v${CURRENT}`, "v0.0.1", "nightly"]) {
        await publish(tag);
        machine.runs = [];
        vi.resetModules();
        await main("run");
        assert.deepEqual(machine.runs, [], tag);
    }
    await publish("v99.1.0", "new", { platform: "linux" });
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, []);
    assert.equal(logged.mock.calls.at(-1)?.[0], `v99.1.0 has no agent-chat-bridge-darwin-${process.arch} and its signature`);
    machine.release = null;
    vi.resetModules();
    await main("run");
    assert.deepEqual(machine.runs, [], "offline, as release-feed.mjs says in the log");
});

test("update, executable: an executable not signed by the release key is not installed, and the user is told", async () => {
    const exe = asExecutable();
    machine.patched = true;
    await import("../scripts/release-key.mjs");
    await publish("v99.0.0", "new", { signedBy: null });
    await main("run");
    assert.equal(readFileSync(exe, "utf8"), "old");
    assert.deepEqual(machine.runs.at(-1), failure(`La versión 99.0.0 de agent-chat-bridge no lleva una firma válida, así que no la he instalado. Sigues con la ${CURRENT}.`));
});

test("update, executable: on Windows the running executable is renamed aside, and the next run removes it", async () => {
    const exe = asExecutable();
    machine.patched = true;
    await import("../scripts/release-key.mjs");
    await publish("v99.0.0", "new", { platform: "win32" });
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
        await main("run");
    } finally {
        Object.defineProperty(process, "platform", { value: "darwin" });
    }
    assert.deepEqual([readFileSync(exe, "utf8"), readFileSync(`${exe}.old`, "utf8")], ["new", "old"]);
    machine.release = null;
    vi.resetModules();
    await main("run");
    assert.equal(existsSync(`${exe}.old`), false);
});

test("repatch, executable: where apply runs at once, it runs the executable on disk, the new one after an update", async () => {
    asExecutable();
    vi.doMock("../scripts/os/index.mjs", async () => {
        const darwin = await import("../scripts/os/darwin.mjs");
        return { system: { ...darwin, runApply: agent => agent.apply() } };
    });
    machine.running = false;
    await main("run");
    assert.equal(machine.runs.at(-1), `${EXE()} repatch apply`);
    vi.doUnmock("../scripts/os/index.mjs");
});
