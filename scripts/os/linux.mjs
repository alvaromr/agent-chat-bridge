// Linux (README «Requirements»): the .deb or .tar.gz only bootstraps Discord, which installs itself into
// ~/.config/discord, one app-<version> folder per update (scripts/os/app-folders.mjs), and the user can write it, so
// `apply` runs as is. zenity dialogs, notify-send, and systemd user units. Flatpak and Snap are not supported.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { startClassic as launcherStartClassic, startsPhoenix as launcherStartsPhoenix } from "../../mod/src/launcherSettings.mts";
import { APP_NAME } from "../../mod/src/name.mts";
import { appDataDir } from "../../mod/src/platform.mts";
import { newestResources } from "./app-folders.mjs";
import { exec } from "./exec.mjs";
import { claudeInstall, redirected, running, schedulerHint, shellScript, shellWord } from "./posix.mjs";

export { claudeInstall, redirected, running, schedulerHint };

// Stryker disable next-line StringLiteral: Linux is appDataDir's last case, which any other name falls to as well.
const CONFIG = appDataDir("linux", process.env, homedir());
const UNIT = `${APP_NAME}-repatch`;
const UNITS = join(CONFIG, "systemd", "user");
/** What a desktop dialog needs from the session that installed the units, which systemd doesn't pass on. */
const SESSION = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];

const DISCORD = join(CONFIG, "discord");
export const resources = () => newestResources(DISCORD);
/** Whether Discord's launcher starts Phoenix, and to have it start the app patched here. */
export const startsPhoenix = () => launcherStartsPhoenix(DISCORD);
export const startClassic = () => launcherStartClassic(DISCORD);
/** Not told: no Phoenix has been seen on Linux, so nothing says how its process is listed. */
export const phoenixRunning = () => false;
export const logFile = (/** @type {string} */ state) => join(state, "repatch.log");
export const permissionHint = "";
/** Only macOS keeps other programs out of Discord's folder (darwin.mjs). */
export const accessBlocked = () => null;
/** So no step is handed over to another app, nor served here. */
export const handOver = () => null;
export const serveStep = () => false;
/** Nor does any permission keep the user's programs from changing Discord. */
export const writeHint = () => "";
/** Only macOS rejects an app patched before its first start (darwin.mjs): here Discord can be patched at once. */
export const patchBlocked = () => null;
/** Asked only while the patch is blocked, which it never is here. */
export const runningUnpatched = () => false;
/** @type {(args: string[]) => [string, string[]]} */
export const pnpm = args => ["pnpm", args];

export const quit = () => void exec("pkill", ["-x", "Discord"]);
// Detached, so the check doesn't wait for Discord to close.
export const open = () => void exec("sh", ["-c", "setsid -f discord >/dev/null 2>&1"]);
/**
 * A UTF-8 locale for the desktop tools: without one, as a systemd unit may start, zenity rejects any text with
 * accents ("This option is not available", seen with Debian 12's zenity 3.44).
 */
const UTF8 = { env: { LC_ALL: "C.UTF-8" } };

export const notify = text => void exec("notify-send", [APP_NAME, text], false, UTF8);

/**
 * Whether the user chose `yes`. Without zenity it throws, so the check fails and tells the user (`alert`), rather than
 * take a question never shown for a no.
 */
export function ask(question, yes, no) {
    const answer = exec("zenity", ["--question", `--title=${APP_NAME}`, `--text=${question}`, `--ok-label=${yes}`, `--cancel-label=${no}`, "--no-markup"], true, UTF8);
    return { ok: answer.ok, reason: answer.stderr.trim() };
}

/**
 * A dialog that stays until the user closes it with `ok`; whether it showed. zenity also answers no when its window is
 * closed, so "not shown" can be a dialog already read. Without zenity it doesn't show, and the reason says so.
 */
export function alert(text, ok) {
    try {
        const shown = exec("zenity", ["--warning", `--title=${APP_NAME}`, `--text=${text}`, `--ok-label=${ok}`, "--no-markup"], true, UTF8);
        return { ok: shown.ok, reason: shown.stderr.trim() };
    } catch (err) {
        return { ok: false, reason: /** @type {Error} */ (err).message };
    }
}

/** The user can write Discord's folder: `apply` runs right away. */
export const runApply = (/** @type {{ apply: () => void }} */ agent) => agent.apply();

const unitText = agent => ({
    [`${UNIT}.service`]: `[Unit]\nDescription=${APP_NAME}: re-patch Discord and offer new releases\n\n`
        + `[Service]\nType=oneshot\nExecStart=/bin/sh ${shellWord(join(agent.state, "repatch-run.sh"))}\n`,
    [`${UNIT}.timer`]: `[Unit]\nDescription=${APP_NAME}: hourly check\n\n[Timer]\nOnStartupSec=2min\nOnUnitActiveSec=1h\n\n`
        + "[Install]\nWantedBy=timers.target\n"
});

const systemctl = args => {
    if (!exec("systemctl", ["--user", ...args]).ok) throw new Error(`systemctl --user ${args.join(" ")} failed`);
};

/**
 * Writes the script and the units: the check runs two minutes after login and hourly. Discord updates when it starts,
 * as on Windows, so an hour is the longest it stays unpatched.
 * @param {{ state: string, command: string[], path: string, log: string }} agent
 */
export function installAgent(agent) {
    const session = Object.fromEntries(SESSION.flatMap(name => process.env[name] ? [[name, process.env[name]]] : []));
    writeFileSync(join(agent.state, "repatch-run.sh"), shellScript(agent, "run", session));
    mkdirSync(UNITS, { recursive: true });
    for (const [name, text] of Object.entries(unitText(agent))) writeFileSync(join(UNITS, name), text);
    systemctl(["daemon-reload"]);
    systemctl(["enable", "--now", `${UNIT}.timer`]);
    return [];
}

/** Stops and removes the units and the script. */
export function uninstallAgent(/** @type {{ state: string }} */ agent) {
    // Units that were never installed fail to disable, which an uninstall allows: systemctl prints why in any case.
    exec("systemctl", ["--user", "disable", "--now", `${UNIT}.timer`]);
    for (const name of ["service", "timer"]) rmSync(join(UNITS, `${UNIT}.${name}`), { force: true });
    rmSync(join(agent.state, "repatch-run.sh"), { force: true });
    systemctl(["daemon-reload"]);
    return [];
}
