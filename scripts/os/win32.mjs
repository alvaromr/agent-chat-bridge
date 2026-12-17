// Windows (tested on 64-bit Windows, docs/decisions/linux-untested.md): Discord under %LOCALAPPDATA%\Discord, one
// app-<version> folder per update (scripts/os/app-folders.mjs), PowerShell message boxes, and a scheduled task. The user
// can write Discord's folder, so `apply` runs as is; a packaged app's container may not (`redirected`).
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

import { startClassic as launcherStartClassic, startsPhoenix as launcherStartsPhoenix } from "../../mod/src/launcherSettings.mts";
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
        + "abierta desde el menú Inicio; esa copia puedes borrarla.",
    atSignIn: (/** @type {string} */ reason) => "No se ha podido crear la tarea que comprueba Discord cada hora "
        + `(schtasks: ${reason}); el software de seguridad o una directiva de Windows pueden bloquearlo. En su lugar, la `
        + "comprobación arrancará cada vez que inicies sesión en Windows y se repetirá cada hora mientras la sesión siga "
        + "abierta, empezando en tu próximo inicio de sesión."
};

export const resources = () => newestResources(DISCORD);
/** Whether Discord's launcher starts Phoenix, and to have it start the app patched here. */
export const startsPhoenix = () => launcherStartsPhoenix(DISCORD);
export const startClassic = () => launcherStartClassic(DISCORD);
/** Not told: no Phoenix has been seen on Windows, so nothing says how its process is listed. */
export const phoenixRunning = () => false;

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
/** Why neither the task nor the Run value may be set up: Windows lets security software and policies block both. */
export const schedulerHint = "El software de seguridad o una directiva de Windows pueden bloquear schtasks.exe y "
    + "PowerShell, que la preparan: pide que los permitan.";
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
    true, { env: { ACB_TEXT: text } });
}

/** A notice from the tray that goes by itself, with nothing to click; whether PowerShell ran it without an error. */
export const notify = text => exec("powershell.exe", ["-NoProfile", "-Command", "$ErrorActionPreference = 'Stop'; "
    + "Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $icon = New-Object System.Windows.Forms.NotifyIcon; "
    + "$icon.Icon = [System.Drawing.SystemIcons]::Information; $icon.Visible = $true; "
    + `$icon.ShowBalloonTip(10000, '${APP_NAME}', $env:ACB_TEXT, 'Info'); Start-Sleep -Seconds 10; $icon.Dispose()`],
false, { env: { ACB_TEXT: text } }).ok;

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
const signInPath = state => join(state, "repatch-signin.ps1");
/** A text PowerShell reads as it is. */
const psString = text => `'${text.replaceAll("'", "''")}'`;
/** The command that runs a script in a hidden PowerShell, as the task and the Run value hold it. */
const hidden = script => `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script}"`;
/** Where Windows keeps what starts at the user's sign-in, which the user can write without being an administrator. */
const RUN_KEY = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/** Runs PowerShell commands that stop at their first error, with `env` added; whether they ran, and why not. */
const powershell = (/** @type {string} */ commands, /** @type {Record<string, string>} */ env) =>
    exec("powershell.exe", ["-NoProfile", "-Command", `$ErrorActionPreference = 'Stop'; ${commands}`], true, { env });

/**
 * The scheduler's fallback where schtasks is blocked: a Run value that starts, at each sign-in, a hidden PowerShell
 * that runs the check and then again every hour, until the session ends or uninstall removes the check's script.
 * PowerShell, which Microsoft signs, writes the value. Whether it was written, and why not.
 */
export function startAtSignIn(/** @type {string} */ state) {
    const run = runPath(state);
    const signIn = signInPath(state);
    writeFileSync(signIn, `while (Test-Path -LiteralPath ${psString(run)}) {\n    & ${psString(run)}\n    Start-Sleep -Seconds 3600\n}\n`);
    // A new account may lack the Run key; New-Item -Force on one that exists would empty it, hence the Test-Path.
    const written = powershell(`if (-not (Test-Path -Path '${RUN_KEY}')) { [void](New-Item -Path '${RUN_KEY}' -Force) }; `
        + `Set-ItemProperty -Path '${RUN_KEY}' -Name $env:ACB_NAME -Value $env:ACB_VALUE`, { ACB_NAME: TASK, ACB_VALUE: hidden(signIn) });
    if (!written.ok) rmSync(signIn);
    return written;
}

/** Removes the Run value, if there, and its script. */
export function stopAtSignIn(/** @type {string} */ state) {
    const removed = powershell(`if ($null -ne (Get-ItemProperty -Path '${RUN_KEY}' -Name $env:ACB_NAME -ErrorAction SilentlyContinue)) `
        + `{ Remove-ItemProperty -Path '${RUN_KEY}' -Name $env:ACB_NAME }`, { ACB_NAME: TASK });
    if (!removed.ok) throw new Error(`PowerShell couldn't remove the Run value ${TASK}: ${removed.stderr.trim()}`);
    rmSync(signInPath(state), { force: true });
}

/**
 * Writes the script and the hourly task that runs it hidden; Discord updates whenever it starts, so an hour is the
 * longest it stays unpatched. Where schtasks is blocked, as security software or a policy may do, the Run value instead
 * (`startAtSignIn`), and the user reads what changes; a fallback left by an earlier install goes once the task is there.
 * @param {{ state: string, command: string[], path: string, log: string }} agent
 */
export function installAgent(agent) {
    const run = runPath(agent.state);
    const created = exec("schtasks", ["/Create", "/F", "/SC", "HOURLY", "/TN", TASK, "/TR", hidden(run)], true);
    const blocked = created.stderr.trim();
    if (created.ok) {
        stopAtSignIn(agent.state);
    } else {
        const signIn = startAtSignIn(agent.state);
        if (!signIn.ok) {
            throw new Error(`schtasks couldn't create ${TASK}: ${blocked}; nor could PowerShell write the Run value: `
                + signIn.stderr.trim());
        }
    }
    writeFileSync(run, (REPO ? `Set-Location ${psString(REPO)}\n` : "") + `$env:PATH = ${psString(agent.path)}\n`
        + `& ${[...agent.command, "run"].map(psString).join(" ")} *>> ${psString(agent.log)}\n`);
    return created.ok ? [] : [TEXT.atSignIn(blocked)];
}

/** Removes the task, the Run value and their scripts. */
export function uninstallAgent(/** @type {{ state: string }} */ agent) {
    if (exec("schtasks", ["/Query", "/TN", TASK], true).ok && !exec("schtasks", ["/Delete", "/F", "/TN", TASK]).ok)
        throw new Error(`schtasks couldn't delete ${TASK}`);
    stopAtSignIn(agent.state);
    rmSync(runPath(agent.state), { force: true });
    return [];
}
