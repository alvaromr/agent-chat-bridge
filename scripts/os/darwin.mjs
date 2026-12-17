// macOS (tested): Discord in /Applications or, since Discord 0.0.424, in the app-<version> folder that the launcher it
// leaves in /Applications starts, patched only once it has run (`patchBlocked`); AppleScript dialogs, a LaunchAgent,
// and a helper app that patches Discord and, where macOS keeps this program out of Discord's folder, does all that
// touches it (`handOver`).
// macOS lets only an app with its App Management permission change another app, and grants it to one exact build: so
// the helper stays the same build, and what it runs lives in a script beside it.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

import { startClassic as launcherStartClassic, startsPhoenix as launcherStartsPhoenix } from "../../mod/src/launcherSettings.mts";
import { APP_NAME } from "../../mod/src/name.mts";
import { REPO, STATE } from "../bundle.mjs";
import { appFolders, newestApp } from "./app-folders.mjs";
import { exec, output } from "./exec.mjs";
import { claudeInstall, redirected, running, schedulerHint, shellScript, shellWord } from "./posix.mjs";

export { claudeInstall, redirected, running, schedulerHint };

/**
 * What the helper's and the LaunchAgent's scripts run, and where (scripts/hand-over.mjs).
 * @typedef {{ state: string, command: string[], path: string, log: string }} Agent
 */

/** The whole app before Discord 0.0.424; since then, a launcher without app.asar. */
const RESOURCES = "/Applications/Discord.app/Contents/Resources";
/**
 * Where Discord's updater keeps a copy of each version, one app-<version> folder per update (since 0.0.422), and, in
 * `install-state/app.toml`, the version the launcher starts first: `next = "0.0.424"`.
 */
const DISCORD = join(homedir(), "Library", "Application Support", "discord");
const INSTALL_STATE = join(DISCORD, "install-state");
const APP_STATE = join(INSTALL_STATE, "app.toml");
/** The resources of the last app-<version> folder Discord was seen running from unpatched (`patchBlocked`). */
const RAN_UNPATCHED = join(STATE, "ran-unpatched");
/**
 * Left once macOS has denied Discord's folder to a program other than the helper: from then on only the helper tries
 * it, since macOS 27 tells the user of every denial, and the check runs hourly.
 */
const NEEDS_HELPER = join(STATE, "needs-helper");
/** The variables the helper is started with: the step it does and the file it leaves the answer in. */
const STEP = "AGENT_CHAT_BRIDGE_STEP";
const ANSWER = "AGENT_CHAT_BRIDGE_ANSWER";
/** Whether this process is the helper's, or runs under it, and so has its permissions. */
const inHelper = () => Boolean(process.env[ANSWER]);
const LABEL = `local.${APP_NAME}.repatch`;
const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
/** The helper's name says what it does, as the user sees it in macOS's permission lists. */
const HELPER_NAME = `Reparchear Discord (${APP_NAME})`;
/**
 * How often launchd runs the check besides login and Discord's changes: hourly, as on the other systems, for new
 * releases and for a patch that waits for Discord to be closed, or for a clean tree.
 */
const CHECK_INTERVAL_S = 3_600;

const minutes = (/** @type {number} */ ms) => `${Math.ceil(ms / 60_000)} minutos`;

/** What the user reads on macOS only. */
const TEXT = {
    grant: `Falta un paso: arrastra «${HELPER_NAME}», que te he mostrado en el Finder, a Ajustes → Privacidad y `
        + "seguridad → Gestión de las apps, que te he abierto, y actívala. Sin ese permiso, macOS no la deja parchear Discord.",
    grantBoth: `Te he abierto ese ajuste. Antes de repetir, arrastra también «${HELPER_NAME}», que te he mostrado en el `
        + "Finder, a Gestión de las apps, en la misma pantalla de Privacidad y seguridad, y actívala: sin ese permiso, "
        + "macOS no la deja parchear Discord.",
    revoke: `Quita «${HELPER_NAME}» de Gestión de las apps y, si está, de Archivos y carpetas.`,
    write: app => `Da a ${app} el permiso Gestión de las apps (Ajustes → Privacidad y seguridad) y repite.`,
    asking: wait => `Se lo pido a «${HELPER_NAME}» y espero su respuesta, ${minutes(wait)} como mucho. `
        + "Mientras tanto no saldrá nada más aquí.",
    noAnswer: log => `«${HELPER_NAME}» no ha podido terminar. Mira ${log}.`,
    noAnswerYet: (wait, log) => `«${HELPER_NAME}» no ha respondido en ${minutes(wait)}, así que dejo de esperar. Si macOS te `
        + `pregunta algo sobre esa app, permítelo y repite. Si no, mira ${log}: dice qué estaba haciendo.`,
    permission: `Si dice EPERM, activa «${HELPER_NAME}» en Ajustes → Privacidad y seguridad → Gestión de las apps; si dice `
        + "que macOS no deja leer la carpeta de Discord, activa Discord para ella en Archivos y carpetas.",
    noAccess: `macOS protege la carpeta de Discord (${DISCORD}) y no deja que la lea «${HELPER_NAME}», la app que lo hace `
        + `por ${APP_NAME}. Ve a Ajustes → Privacidad y seguridad → Archivos y carpetas, activa Discord en esa app (quizá `
        + "tras pulsar su botón ⓘ; si la app no está en la lista, añádela con +) y repite. No se ha cambiado nada en "
        + "Discord.",
    notRun: "Esta versión de Discord aún no ha arrancado sin parche, y si la parcheo ahora macOS la dará por dañada y no "
        + "la dejará abrir. Abre Discord (si ya está abierto, ciérralo y vuelve a abrirlo), espera a que cargue y "
        + "repite: te pedirá que lo cierres.",
    otherRunning: (running, target) => `Discord está abierto desde ${running}, pero la versión que hay que parchear es `
        + `${target}, que aún no ha arrancado. Cierra Discord del todo (Cmd+Q), ábrelo, espera a que cargue y repite. Si `
        + `vuelve a salir esto, Discord no está pasando a ${target}: no se puede parchear hasta que lo haga.`,
    unknownRunning: apps => `Discord está abierto, pero macOS no dice desde qué carpeta, y hay varias (${apps.join(", ")}): no `
        + "sé si la versión que hay que parchear ya ha arrancado, y sin saberlo macOS podría darla por dañada. Cierra "
        + "Discord del todo (Cmd+Q), ábrelo, espera un minuto a que borre la versión anterior y repite."
};

/**
 * Why this program can't read Discord's folder, in the user's words, or null. Since macOS 27, XProtect's list of
 * protected apps, Discord among them, keeps other developers' programs out of their data until the user allows each in
 * Privacy & Security (macOS 27 release notes, «System Integrity Protection»). The user can allow only a program with a
 * bundle ID (the same notes' known issue 184660124), which neither the executable nor the LaunchAgent has: the helper
 * does, and it is the one the user is told to allow.
 */
export function accessBlocked() {
    if (!inHelper() && existsSync(NEEDS_HELPER)) return TEXT.noAccess;
    try {
        readdirSync(DISCORD);
        return null;
    } catch (err) {
        const code = /** @type {NodeJS.ErrnoException} */ (err).code;
        if (code === "ENOENT") return null;
        if (code !== "EPERM" && code !== "EACCES") throw err;
        if (!inHelper()) {
            mkdirSync(STATE, { recursive: true });
            writeFileSync(NEEDS_HELPER, "");
        }
        return TEXT.noAccess;
    }
}

/**
 * The resources of the newest app-<version> folder, the version a Discord opened next ends up running, or null before
 * the launcher has set one up. app.toml doesn't say it: closing Discord points it back at the version that ran, and on
 * the next start that one moves to the newest at once (0.0.426 to 0.0.427, on 2026-12-14).
 */
function launcherResources() {
    const app = newestApp(DISCORD);
    return app && join(app, "Discord.app", "Contents", "Resources");
}

/**
 * The app in /Applications while it has its app.asar, patched or not, and otherwise the newest under the launcher. The
 * order matters: before the launcher arrives, the updater has already copied the next version into its app-<version>
 * folder, which isn't the one running.
 */
export const resources = () => ["app.asar", "_app.asar"].some(file => existsSync(join(RESOURCES, file))) ? RESOURCES : launcherResources();
/** The executable of each of the user's processes: its path, or only its name where macOS doesn't give the path. */
const executables = () => output("ps", ["-xo", "comm="]).split("\n");
/** One of Discord's helpers, listed by its name alone: `Discord Helper (Renderer)`, whole, cut or in parentheses. */
const HELPER_WITHOUT_PATH = /^\(?Discord Helper/;
/** Whether the launcher starts Phoenix: never with the whole app in /Applications, which came before the launcher. */
export const startsPhoenix = () => resources() !== RESOURCES && launcherStartsPhoenix(DISCORD);
/** Has it start the app patched here. */
export const startClassic = () => launcherStartClassic(DISCORD);
/** Whether what runs now is Phoenix. */
export const phoenixRunning = () => executables().some(path => path.startsWith(join(DISCORD, "phoenix-")));
/**
 * Why Discord can't be patched yet, or null. Gatekeeper scans an app the first time it starts and keeps the result for
 * that bundle: patched before that start, the scan finds its seal broken, and macOS calls the app damaged and won't
 * open it, even once restored; patched after, the pass it kept holds (seen with Discord 0.0.424 on 2026-11-26). So an
 * app-<version> folder of the launcher is patched only once Discord has run from it unpatched, or when it is patched
 * already, since a new loader changes nothing for Gatekeeper. This notes that run when it sees the app's helpers:
 * Discord's own code starts them, so the scan is over. Helpers without a path run from the only app-<version> folder
 * there is; with more than one, nothing says from which. The app in /Applications is patched as before the launcher,
 * which Gatekeeper never rejected.
 */
export function patchBlocked() {
    const dir = resources();
    if (!dir || dir === RESOURCES || existsSync(join(dir, "_app.asar"))) return null;
    const apps = appFolders(DISCORD);
    const running = executables();
    const withoutPath = running.some(name => HELPER_WITHOUT_PATH.test(name));
    if (running.some(path => path.startsWith(join(dirname(dir), "Frameworks", "/"))) || (withoutPath && apps.length === 1)) {
        mkdirSync(STATE, { recursive: true });
        writeFileSync(RAN_UNPATCHED, dir);
    }
    if (existsSync(RAN_UNPATCHED) && readFileSync(RAN_UNPATCHED, "utf8") === dir) return null;
    const target = apps.find(app => dir.startsWith(join(DISCORD, app, "/")));
    const other = apps.find(app => app !== target && running.some(path => path.startsWith(join(DISCORD, app, "/"))));
    if (other) return TEXT.otherRunning(other, target);
    return withoutPath ? TEXT.unknownRunning(apps) : TEXT.notRun;
}
/**
 * Whether Discord runs unpatched from an app-<version> folder, the newest or not: the updater can set up another one
 * seconds after Discord starts (0.0.427, 25 s after the first start of 0.0.426, on 2026-12-14).
 */
export const runningUnpatched = () => executables().some(path => {
    if (!path.startsWith(join(DISCORD, "app-")) || !path.endsWith("/Contents/MacOS/Discord")) return false;
    const dir = join(dirname(dirname(path)), "Resources");
    return existsSync(join(dir, "app.asar")) && !existsSync(join(dir, "_app.asar"));
});
export const logFile = () => join(homedir(), "Library", "Logs", `${APP_NAME}-repatch.log`);
export const permissionHint = TEXT.permission;
/** What to do when macOS doesn't let this process change Discord: the app that needs the permission is the one it runs in. */
export const writeHint = () => TEXT.write(inHelper() ? `«${HELPER_NAME}»` : "tu terminal");
/** @type {(args: string[]) => [string, string[]]} */
export const pnpm = args => ["pnpm", args];

const quoted = text => JSON.stringify(text);

// AppleScript would start a closed Discord in order to quit it: the caller quits only a running one.
export const quit = () => void exec("osascript", ["-e", 'quit app "Discord"']);
export const open = () => void exec("open", ["-a", "Discord"]);
export const notify = text => void exec("osascript", ["-e", `display notification ${quoted(text)} with title ${quoted(APP_NAME)}`]);

/** Whether the user chose `yes`; `no` is the cancel button, so it answers with an error. */
export function ask(question, yes, no) {
    const answer = exec("osascript", ["-e", `display dialog ${quoted(question)} with title ${quoted(APP_NAME)}`
        + ` buttons {${quoted(no)}, ${quoted(yes)}} default button ${quoted(yes)} cancel button ${quoted(no)} with icon caution`], true);
    return { ok: answer.ok, reason: answer.stderr.trim() };
}

/** A dialog that stays until the user closes it with `ok`; whether it showed. */
export function alert(text, ok) {
    const shown = exec("osascript", ["-e", `display dialog ${quoted(text)} with title ${quoted(APP_NAME)}`
        + ` buttons {${quoted(ok)}} default button ${quoted(ok)} with icon caution`], true);
    return { ok: shown.ok, reason: shown.stderr.trim() };
}

const helperPath = state => join(state, `${HELPER_NAME}.app`);
const applyPath = state => join(state, "repatch-apply.sh");
const runPath = state => join(state, "repatch-run.sh");

/** The helper patches Discord: it runs `apply` with its permission, which the agent lacks and the helper's own check has. */
export function runApply(/** @type {{ state: string, apply: () => void }} */ agent) {
    if (inHelper()) agent.apply();
    else exec("open", [helperPath(agent.state)]);
}

/**
 * Has the helper do a step that touches Discord's folder, where macOS keeps this program out of it, and returns its
 * answer; null where this process can do the step itself. macOS takes what the helper's script runs for the helper. It
 * is started as an instance of its own, so a check that waits for the user doesn't hold it, and in the background, as
 * the check is hourly. When the question whether it has access (`access`) gets a no, the user is shown the helper and
 * the setting. Without an answer in `wait` ms it stops waiting. Whoever runs a command is told that it waits and, if
 * so, that no answer came; an `unattended` step has no one to read either, and fails.
 * @param {Agent} agent
 * @param {string} step
 * @param {{ wait: number, unattended: boolean }} options
 * @returns {import("./exec.mjs").Answer | null}
 */
export function handOver(agent, step, { wait, unattended }) {
    if (inHelper() || !accessBlocked()) return null;
    prepareHelper(agent);
    const file = join(agent.state, `helper-answer-${process.pid}.json`);
    rmSync(file, { force: true });
    if (!unattended) console.error(TEXT.asking(wait));
    const { timedOut } = exec("open", ["-W", "-n", "-g", "--env", `${STEP}=${step}`, "--env", `${ANSWER}=${file}`, helperPath(agent.state)],
        false, { timeout: wait });
    if (!existsSync(file)) {
        const stderr = timedOut ? TEXT.noAnswerYet(wait, agent.log) : TEXT.noAnswer(agent.log);
        if (unattended) throw new Error(stderr);
        return { ok: false, stdout: "", stderr };
    }
    const answer = JSON.parse(readFileSync(file, "utf8"));
    rmSync(file);
    if (step !== "access" || answer.ok) return answer;
    exec("open", ["-R", helperPath(agent.state)]);
    exec("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders"]);
    return { ...answer, stderr: `${answer.stderr}\n${TEXT.grantBoth}` };
}

/**
 * In the helper, when it was started for a step: does it with `run` and leaves the answer; whether it was.
 * @param {(step: import("../hand-over.mjs").Step) => import("./exec.mjs").Answer} run
 */
export function serveStep(run) {
    const step = /** @type {import("../hand-over.mjs").Step | undefined} */ (process.env[STEP]), file = process.env[ANSWER];
    if (!step || !file) return false;
    delete process.env[STEP]; // an `apply` the step runs is the patch, not this step again
    // Renamed into place, so whoever stops waiting right then never reads half an answer.
    writeFileSync(`${file}.new`, JSON.stringify(run(step)));
    renameSync(`${file}.new`, file);
    return true;
}

/** Writes the script the helper runs, and the helper; returns whether it built one (`buildHelper`). */
function prepareHelper(/** @type {Agent} */ agent) {
    writeFileSync(applyPath(agent.state), shellScript(agent, "apply"));
    return buildHelper(agent.state);
}

/**
 * Builds the helper app, unless the one there already runs the same AppleScript: a new build, even of the same
 * source, loses the permissions macOS granted to the old one. Returns whether it built one.
 */
function buildHelper(state) {
    const helper = helperPath(state);
    const source = `do shell script ${quoted(`/bin/sh ${shellWord(applyPath(state))}`)}`;
    const compiled = join(helper, "Contents", "Resources", "Scripts", "main.scpt");
    if (existsSync(compiled) && output("osadecompile", [compiled]) === source) return false;
    rmSync(helper, { recursive: true, force: true });
    output("osacompile", ["-o", helper, "-e", source]);
    // Its executable and bundle name are what macOS's permission lists show.
    const info = join(helper, "Contents", "Info.plist");
    renameSync(join(helper, "Contents", "MacOS", "applet"), join(helper, "Contents", "MacOS", HELPER_NAME));
    /** @type {[string, string][]} */
    const names = [["CFBundleExecutable", HELPER_NAME], ["CFBundleName", HELPER_NAME], ["CFBundleIdentifier", `${LABEL}.helper`]];
    for (const [key, value] of names)
        output("plutil", ["-replace", key, "-string", value, info]);
    // No Dock icon: where the helper runs the check (`handOver`), it would show every hour.
    output("plutil", ["-replace", "LSUIElement", "-bool", "true", info]);
    output("codesign", ["--force", "--sign", "-", helper]);
    return true;
}

/**
 * The LaunchAgent: at login, when /Applications, its Discord's Resources or, under the launcher, the version it starts
 * change, and hourly. That version is in app.toml: its folder changes when the updater creates it or renames a new one
 * into place, and the file itself when it is rewritten in place. Discord's updater also rewrites it a few seconds after
 * each start (seen with 0.0.424), when Discord already runs from the version it names: so the check, which patches a
 * new version only once Discord has run from it (`patchBlocked`), runs again when Discord restarts into it.
 */
function launchAgent(state, log) {
    const string = value => `<string>${value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</string>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>${string(LABEL)}
    <key>ProgramArguments</key>
    <array>${string("/bin/sh")}${string(runPath(state))}</array>${REPO ? `
    <key>WorkingDirectory</key>${string(REPO)}` : ""}
    <key>WatchPaths</key>
    <array>${string("/Applications")}${string(RESOURCES)}${string(INSTALL_STATE)}${string(APP_STATE)}</array>
    <key>RunAtLoad</key><true/>
    <key>StartInterval</key><integer>${CHECK_INTERVAL_S}</integer>
    <key>StandardOutPath</key>${string(log)}
    <key>StandardErrorPath</key>${string(log)}
</dict>
</plist>
`;
}

const domain = () => `gui/${userInfo().uid}`;

function unload() {
    if (exec("launchctl", ["print", `${domain()}/${LABEL}`], true).ok && !exec("launchctl", ["bootout", domain(), PLIST]).ok)
        throw new Error(`launchctl couldn't unload ${LABEL}`);
}

/**
 * Writes the scripts, the helper and the LaunchAgent, and loads it; returns what the user still has to do.
 * @param {Agent} agent
 */
export function installAgent(agent) {
    unload();
    writeFileSync(runPath(agent.state), shellScript(agent, "run"));
    const built = prepareHelper(agent);
    mkdirSync(dirname(PLIST), { recursive: true });
    writeFileSync(PLIST, launchAgent(agent.state, agent.log));
    if (!exec("launchctl", ["bootstrap", domain(), PLIST]).ok) throw new Error(`launchctl couldn't load ${PLIST}`);
    if (!built) return [];
    exec("open", ["-R", helperPath(agent.state)]);
    exec("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles"]);
    return [TEXT.grant];
}

/** Unloads and removes the LaunchAgent, the helper and its scripts; returns what the user still has to do. */
export function uninstallAgent(/** @type {{ state: string }} */ agent) {
    unload();
    for (const file of [PLIST, helperPath(agent.state), applyPath(agent.state), runPath(agent.state), NEEDS_HELPER])
        rmSync(file, { recursive: true, force: true });
    return [TEXT.revoke];
}
