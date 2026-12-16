// Windows (tested on 64-bit Windows, docs/decisions/linux-untested.md): Discord under %LOCALAPPDATA%\Discord, one
// app-<version> folder per update (scripts/os/app-folders.mjs), PowerShell message boxes, and a scheduled task. The user
// can write Discord's folder, so `apply` runs as is; a packaged app's container may not (`redirected`).
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

import { APP_NAME } from "../../mod/src/name.mts";
import { appDataDir } from "../../mod/src/platform.mts";
import { REPO } from "../bundle.mjs";
import { newestResources } from "./app-folders.mjs";
import { exec } from "./exec.mjs";

const LOCAL = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
const DISCORD = join(LOCAL, "Discord");
const TASK = `${APP_NAME}-repatch`;
/** The user's AppData folders, each by the name its private copy has in a packaged app's folder (`redirected`). */
const APP_DATA = { Roaming: appDataDir("win32", process.env, homedir()), Local: LOCAL };
const PACKAGES = join(LOCAL, "Packages");

/** What the user reads on Windows only. */
const TEXT = {
    redirected: (/** @type {string} */ dir, /** @type {string} */ copy) => "Windows no deja que este programa escriba "
        + `en ${dir}: lo guarda en ${copy}, la copia privada de la app empaquetada desde la que lo ejecutas (como la app `
        + "de Claude), y Discord no la ve. No se ha cambiado nada en Discord. Repite el comando en una PowerShell "
        + "abierta desde el menú Inicio; esa copia puedes borrarla."
};

export const resources = () => newestResources(DISCORD);

/**
 * How Claude Code's native installer runs, as the user reads it. It refuses a 32-bit PowerShell, which some terminals
 * open even on 64-bit Windows, saying that Windows is 32-bit; Sysnative reaches the 64-bit one from it.
 */
export const claudeInstall = "irm https://claude.ai/install.ps1 | iex, en una PowerShell de 64 bits: si dice que no "
    + "admite Windows de 32 bits, ábrela con C:\\Windows\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe";

/**
 * Why Discord wouldn't see what this program writes into `dir`, or null. A program started from a packaged (MSIX) app,
 * such as Claude's desktop app, runs in that app's container, where Windows keeps what it writes under AppData in the
 * app's private copy, `Packages\<app>\LocalCache\<Roaming or Local>`, which no other program sees. So a mark written
 * into `dir` is looked for in every app's copy, then removed.
 */
export function redirected(/** @type {string} */ dir) {
    for (const [kind, root] of Object.entries(APP_DATA)) {
        const path = relative(root, dir);
        // On another drive the path stays absolute, and no app's copy has it.
        if (!path.startsWith("..")) return redirectedFrom(dir, kind, path);
    }
    return null;
}

/** `redirected` for a `dir` at `path` in the AppData folder of that `kind`. */
function redirectedFrom(/** @type {string} */ dir, /** @type {string} */ kind, /** @type {string} */ path) {
    const mark = `.${APP_NAME}-${randomUUID()}`;
    // Stryker disable next-line StringLiteral: only the mark's name is looked for, never what it holds.
    writeFileSync(join(dir, mark), "");
    try {
        // Stryker disable next-line ArrayDeclaration: an app that isn't there has no copy either.
        const apps = existsSync(PACKAGES) ? readdirSync(PACKAGES) : [];
        const copy = apps.map(app => join(PACKAGES, app, "LocalCache", kind, path)).find(copy => existsSync(join(copy, mark)));
        return copy ? TEXT.redirected(dir, copy) : null;
    } finally {
        rmSync(join(dir, mark));
    }
}

export const logFile = (/** @type {string} */ state) => join(state, "repatch.log");
export const permissionHint = "";
/** Why the scheduler may refuse, as a user saw it on 2026-12-16 (docs/decisions/linux-untested.md). */
export const schedulerHint = "Un antivirus puede bloquear schtasks.exe, el programa de Windows que la crea: pide que lo "
    + "permita.";
/** Only macOS rejects an app patched before its first start (darwin.mjs): here Discord can be patched at once. */
export const patchBlocked = () => null;
/** Asked only while the patch is blocked, which it never is here. */
export const runningUnpatched = () => false;
// pnpm is a .cmd script there, which Node runs only through the command interpreter.
/** @type {(args: string[]) => [string, string[]]} */
export const pnpm = args => ["cmd.exe", ["/d", "/c", "pnpm", ...args]];

export const running = () => exec("tasklist", ["/FI", "IMAGENAME eq Discord.exe", "/NH"], true).stdout.includes("Discord.exe");
// Closing Discord's window only hides it in the tray: the process has to be ended.
export const quit = () => void exec("taskkill", ["/IM", "Discord.exe", "/F"]);
export const open = () => void exec(join(DISCORD, "Update.exe"), ["--processStart", "Discord.exe"]);

/** A message box, with the text in a variable so that nothing in it is read as PowerShell. */
function messageBox(text, buttons) {
    return exec("powershell.exe", ["-NoProfile", "-Command", "Add-Type -AssemblyName System.Windows.Forms; "
        + `if ([System.Windows.Forms.MessageBox]::Show($env:ACB_TEXT, '${APP_NAME}', '${buttons}') -in 'OK','Yes') { exit 0 } else { exit 1 }`],
    true, { ACB_TEXT: text });
}

/** A notice from the tray that goes by itself, with nothing to click; whether PowerShell ran it without an error. */
export const notify = text => exec("powershell.exe", ["-NoProfile", "-Command", "$ErrorActionPreference = 'Stop'; "
    + "Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $icon = New-Object System.Windows.Forms.NotifyIcon; "
    + "$icon.Icon = [System.Drawing.SystemIcons]::Information; $icon.Visible = $true; "
    + `$icon.ShowBalloonTip(10000, '${APP_NAME}', $env:ACB_TEXT, 'Info'); Start-Sleep -Seconds 10; $icon.Dispose()`],
false, { ACB_TEXT: text }).ok;

/** Whether the user chose yes. Windows' boxes have their own Yes and No buttons, so the question names the choice. */
export function ask(question, yes) {
    const answer = messageBox(`${question}\n\n${yes}?`, "YesNo");
    return { ok: answer.ok, reason: answer.ok ? "" : "No" };
}

/**
 * A message box that stays until the user closes it; whether it showed. Its one button is Windows' own OK, and closing
 * the box answers it too.
 */
export function alert(text) {
    const shown = messageBox(text, "OK");
    return { ok: shown.ok, reason: shown.stderr.trim() };
}

/** The user can write Discord's folder: `apply` runs right away. */
export const runApply = (/** @type {{ apply: () => void }} */ agent) => agent.apply();

const runPath = state => join(state, "repatch-run.ps1");
/** A text PowerShell reads as it is. */
const psString = text => `'${text.replaceAll("'", "''")}'`;

/**
 * Writes the script and the hourly task that runs it hidden; Discord updates whenever it starts, so an hour is the
 * longest it stays unpatched.
 * @param {{ state: string, command: string[], path: string, log: string }} agent
 */
export function installAgent(agent) {
    const run = runPath(agent.state);
    // The task first, so that a schtasks an antivirus blocks leaves no script behind; its first run is an hour away.
    const command = `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${run}"`;
    const created = exec("schtasks", ["/Create", "/F", "/SC", "HOURLY", "/TN", TASK, "/TR", command], true);
    if (!created.ok) throw new Error(`schtasks couldn't create ${TASK}: ${created.stderr.trim()}`);
    writeFileSync(run, (REPO ? `Set-Location ${psString(REPO)}\n` : "") + `$env:PATH = ${psString(agent.path)}\n`
        + `& ${[...agent.command, "run"].map(psString).join(" ")} *>> ${psString(agent.log)}\n`);
    return [];
}

/** Removes the task and its script. */
export function uninstallAgent(/** @type {{ state: string }} */ agent) {
    if (exec("schtasks", ["/Query", "/TN", TASK], true).ok && !exec("schtasks", ["/Delete", "/F", "/TN", TASK]).ok)
        throw new Error(`schtasks couldn't delete ${TASK}`);
    rmSync(runPath(agent.state), { force: true });
    return [];
}
