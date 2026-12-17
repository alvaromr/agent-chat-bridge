// macOS (tested): Discord in /Applications or, since Discord 0.0.424, in the app-<version> folder that the launcher it
// leaves in /Applications starts, patched only once it has run (`patchBlocked`); AppleScript dialogs, a LaunchAgent,
// and a helper app that patches Discord.
// macOS lets only an app with its App Management permission change another app, and grants it to one exact build: so
// the helper stays the same build, and what it runs lives in a script beside it.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

import { APP_NAME } from "../../mod/src/name.mts";
import { REPO, STATE } from "../bundle.mjs";
import { newestApp } from "./app-folders.mjs";
import { exec, output } from "./exec.mjs";
import { claudeInstall, redirected, running, schedulerHint, shellScript, shellWord } from "./posix.mjs";

export { claudeInstall, redirected, running, schedulerHint };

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
const LABEL = `local.${APP_NAME}.repatch`;
const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
/** The helper's name says what it does, as the user sees it in macOS's App Management list. */
const HELPER_NAME = `Reparchear Discord (${APP_NAME})`;
/**
 * How often launchd runs the check besides login and Discord's changes: hourly, as on the other systems, for new
 * releases and for a patch that waits for Discord to be closed, or for a clean tree.
 */
const CHECK_INTERVAL_S = 3_600;

/** What the user reads on macOS only. */
const TEXT = {
    grant: `Falta un paso: arrastra «${HELPER_NAME}», que te he mostrado en el Finder, a Ajustes → Privacidad y `
        + "seguridad → Gestión de las apps, que te he abierto, y actívala. Sin ese permiso, macOS no la deja parchear Discord.",
    revoke: `Quita «${HELPER_NAME}» de Gestión de las apps.`,
    permission: `Si dice EPERM, activa «${HELPER_NAME}» en Ajustes → Privacidad y seguridad → Gestión de las apps; si dice `
        + "que macOS no deja leer la carpeta de Discord, activa Discord para ella en Archivos y carpetas.",
    noAccess: `macOS no me deja leer la carpeta de Discord (${DISCORD}). Desde macOS 27, protege los datos de Discord frente `
        + "a otras aplicaciones, y tú puedes permitirlo: abre Ajustes → Privacidad y seguridad → Archivos y carpetas, busca "
        + "la app desde la que ejecutas esto (tu terminal), activa en ella Discord, ciérrala del todo (Cmd+Q), ábrela y "
        + "repite el comando. No se ha cambiado nada en Discord.",
    notRun: "Esta versión de Discord aún no ha arrancado sin parche, y si la parcheo ahora macOS la dará por dañada y no "
        + "la dejará abrir. Abre Discord (si ya está abierto, ciérralo y vuelve a abrirlo), espera a que cargue y "
        + "repite: te pedirá que lo cierres."
};

/**
 * Why this program can't read Discord's folder, in the user's words, or null. Since macOS 27, XProtect's list of
 * protected apps, Discord among them, keeps other developers' programs out of their data until the user allows each in
 * Privacy & Security (macOS 27 release notes, «System Integrity Protection»). The permission belongs to the app that
 * runs this: a terminal's isn't the LaunchAgent's, nor the helper's.
 */
export function accessBlocked() {
    try {
        if (existsSync(DISCORD)) readdirSync(DISCORD);
        return null;
    } catch (err) {
        const code = /** @type {NodeJS.ErrnoException} */ (err).code;
        if (code !== "EPERM" && code !== "EACCES") throw err;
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
/** The executable of every running process. */
const executables = () => output("ps", ["-axo", "comm="]).split("\n");
/**
 * Why Discord can't be patched yet, or null. Gatekeeper scans an app the first time it starts and keeps the result for
 * that bundle: patched before that start, the scan finds its seal broken, and macOS calls the app damaged and won't
 * open it, even once restored; patched after, the pass it kept holds (seen with Discord 0.0.424 on 2026-11-26). So an
 * app-<version> folder of the launcher is patched only once Discord has run from it unpatched, or when it is patched
 * already, since a new loader changes nothing for Gatekeeper. This notes that run when it sees the app's helpers:
 * Discord's own code starts them, so the scan is over. The app in /Applications is patched as before the launcher,
 * which Gatekeeper never rejected.
 */
export function patchBlocked() {
    const dir = resources();
    if (!dir || dir === RESOURCES || existsSync(join(dir, "_app.asar"))) return null;
    const helpers = join(dirname(dir), "Frameworks", "/");
    if (executables().some(path => path.startsWith(helpers))) {
        mkdirSync(STATE, { recursive: true });
        writeFileSync(RAN_UNPATCHED, dir);
    }
    return existsSync(RAN_UNPATCHED) && readFileSync(RAN_UNPATCHED, "utf8") === dir ? null : TEXT.notRun;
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

/** The helper patches Discord: it runs `apply` with its permission, which the agent lacks. */
export const runApply = (/** @type {{ state: string }} */ agent) => void exec("open", [helperPath(agent.state)]);

/**
 * Builds the helper app, unless the one there already runs the same AppleScript: a new build, even of the same
 * source, loses the permission macOS granted to the old one. Returns whether it built one.
 */
function buildHelper(state) {
    const helper = helperPath(state);
    const source = `do shell script ${quoted(`/bin/sh ${shellWord(applyPath(state))}`)}`;
    const compiled = join(helper, "Contents", "Resources", "Scripts", "main.scpt");
    if (existsSync(compiled) && output("osadecompile", [compiled]) === source) return false;
    rmSync(helper, { recursive: true, force: true });
    output("osacompile", ["-o", helper, "-e", source]);
    // Its executable and bundle name are what the App Management list shows.
    const info = join(helper, "Contents", "Info.plist");
    renameSync(join(helper, "Contents", "MacOS", "applet"), join(helper, "Contents", "MacOS", HELPER_NAME));
    /** @type {[string, string][]} */
    const names = [["CFBundleExecutable", HELPER_NAME], ["CFBundleName", HELPER_NAME], ["CFBundleIdentifier", `${LABEL}.helper`]];
    for (const [key, value] of names)
        output("plutil", ["-replace", key, "-string", value, info]);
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
 * @param {{ state: string, command: string[], path: string, log: string }} agent
 */
export function installAgent(agent) {
    unload();
    writeFileSync(applyPath(agent.state), shellScript(agent, "apply"));
    writeFileSync(runPath(agent.state), shellScript(agent, "run"));
    const built = buildHelper(agent.state);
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
    for (const file of [PLIST, helperPath(agent.state), applyPath(agent.state), runPath(agent.state)]) rmSync(file, { recursive: true, force: true });
    return [TEXT.revoke];
}
