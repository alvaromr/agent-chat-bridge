// The Windows and Linux sides of the scripts (scripts/os/win32.mjs, scripts/os/linux.mjs) and how every system runs a
// command (scripts/os/exec.mjs), with the machine faked: the commands run and what each answers, Discord's folders,
// and a temporary home. What a real run checked, and what not, is in docs/decisions/linux-untested.md. macOS's side is in
// test/repatch.test.mjs. Run with `pnpm test`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, test, vi } from "vitest";

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** The machine: what each command answers, Discord's folders, and every command run with the text it was given. @type {any} */
const machine = vi.hoisted(() => ({}));
vi.mock("node:os", async original => ({ ...(/** @type {any} */ (await original())), homedir: () => machine.home }));
vi.mock("node:child_process", () => ({
    execFileSync: () => { },
    spawnSync: (command, args, options) => {
        const line = [command, ...args].join(" ");
        machine.runs.push(line);
        if (options.stdio === "pipe") machine.piped.push(command);
        if (options.env?.ACB_TEXT !== undefined) machine.texts.push(options.env.ACB_TEXT);
        if (options.env?.LC_ALL !== undefined) machine.locales.push(options.env.LC_ALL);
        if (options.env?.ACB_NAME !== undefined) machine.values.push([options.env.ACB_NAME, options.env.ACB_VALUE]);
        if (command === machine.missing) return { error: new Error(`spawnSync ${command} ENOENT`), status: null };
        // As Node ends a command past its timeout: killed, with what it wrote until then.
        if (command === machine.hung && options.timeout !== undefined) {
            const written = options.stdio === "pipe" ? "partial\n" : null;
            return { error: Object.assign(new Error(`spawnSync ${command} ETIMEDOUT`), { code: "ETIMEDOUT" }), status: null, signal: "SIGTERM", stdout: written, stderr: written };
        }
        const ok = machine.answers[line] ?? machine.answers[command] ?? machine.answers[`${command} ${args[0]}`] ?? true;
        return { status: ok ? 0 : 1, stdout: options.stdio === "pipe" ? machine.stdout[command] ?? "" : null, stderr: options.stdio === "pipe" ? "why\n" : null };
    }
}));
vi.mock("node:fs", async original => {
    const fs = /** @type {any} */ (await original());
    return {
        ...fs,
        existsSync: path => machine.folders.has(path) || fs.existsSync(path),
        readdirSync: path => machine.folders.get(path) ?? fs.readdirSync(path)
    };
});

let home;
beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "os-"));
    Object.assign(machine, { home, runs: [], piped: [], texts: [], locales: [], values: [], answers: {}, stdout: {}, folders: new Map(), missing: null, hung: null });
    vi.stubEnv("LOCALAPPDATA", join(home, "Local"));
    vi.stubEnv("XDG_CONFIG_HOME", join(home, "config"));
    vi.resetModules();
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
});

/** What an install hands the system: its state folder, the check's command, the PATH and the log. */
const agent = (command = ["node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "/repo/scripts/repatch.mjs"]) => {
    const state = join(home, "state");
    mkdirSync(state, { recursive: true });
    return { state, command, path: "/bin:/it's", log: join(state, "repatch.log"), apply: () => machine.runs.push("apply") };
};
/** The release's executable, which has no clone: the check runs its `repatch`, from no folder in particular. */
const asExecutable = () => vi.doMock("node:sea", () => ({ isSea: () => true, getAsset: () => "[]" }));
afterEach(() => void vi.doUnmock("node:sea"));

const win32 = () => import("../scripts/os/win32.mjs");
const linux = () => import("../scripts/os/linux.mjs");

test("exec: added variables join the script's own, and a failed command whose output is read fails with its error", async () => {
    const { exec, output } = await import("../scripts/os/exec.mjs");
    exec("powershell.exe", ["x"], true, { env: { ACB_TEXT: "hola" } });
    assert.deepEqual(machine.texts, ["hola"]);
    machine.answers.git = false;
    assert.throws(() => output("git", ["status"]), { message: "git failed: why" });
});

test("exec: a command past its timeout is ended and fails saying so, rather than holding the check", async () => {
    const { exec, output } = await import("../scripts/os/exec.mjs");
    machine.hung = "git";
    assert.deepEqual(exec("git", ["ls-remote"], true, { timeout: 1000 }),
        { ok: false, stdout: "partial\n", stderr: "partial\ngit ended: no answer in 1000 ms\n", timedOut: true });
    assert.deepEqual(exec("git", ["fetch"], false, { timeout: 1000 }), { ok: false, stdout: null, stderr: "git ended: no answer in 1000 ms\n", timedOut: true });
    assert.throws(() => output("git", ["fetch"], 1000), { message: "git failed: partial\ngit ended: no answer in 1000 ms" });
    assert.throws(() => output("git", ["status"]), { message: "git failed: partial\ngit ended: no answer in 60000 ms" }, "a read never waits forever");
    machine.hung = null;
    assert.equal(exec("git", ["fetch"], false, { timeout: 1000 }).timedOut, false);
});

test("win32: Discord's resources are the newest app folder's, by version, or none without one", async () => {
    const discord = join(home, "Local", "Discord");
    const { resources } = await win32();
    assert.equal(resources(), null);
    machine.folders.set(discord, ["packages", "Update.exe", "app-1.0.9"]);
    assert.equal(resources(), join(discord, "app-1.0.9", "resources"));
    /** @type {[string[], string][]} */
    const cases = [
        [["app-1.0.9", "app-1.0.10", "app-0.9.99", "app-1.0"], "app-1.0.10"], [["app-1.9.0", "app-1.10.0"], "app-1.10.0"],
        [["app-9.0.0", "app-10.0.0"], "app-10.0.0"], [["app-1.0.0", "xapp-9.9.9", "app-9.9.9x"], "app-1.0.0"]
    ];
    for (const [apps, newest] of cases) {
        machine.folders.set(discord, apps);
        assert.equal(resources(), join(discord, newest, "resources"), apps.join(" "));
    }
    machine.folders.set(discord, ["packages"]);
    assert.equal(resources(), null);
});

/**
 * A packaged app's container, as Windows sets it up: what is written into `dir`, under the user's AppData folder of
 * `kind`, lands in the app's private copy (a junction here). Returns that copy.
 */
function packagedApp(/** @type {string} */ dir, /** @type {"Roaming" | "Local"} */ kind) {
    const copy = join(home, "Local", "Packages", "Example.PackagedApp_0123456789abc", "LocalCache", kind, relative(join(home, kind), dir));
    mkdirSync(dir, { recursive: true });
    mkdirSync(dirname(copy), { recursive: true });
    symlinkSync(dir, copy, "junction");
    return copy;
}

test("win32: what is written under AppData from a packaged app's container lands in its private copy, which Discord doesn't see", async () => {
    vi.stubEnv("APPDATA", join(home, "Roaming"));
    const { redirected } = await win32();
    const state = join(home, "Roaming", "agent-chat-bridge");
    const resources = join(home, "Local", "Discord", "app-1.0.9", "resources");
    mkdirSync(join(home, "Local", "Packages", "Microsoft.Other_8wekyb3d8bbwe"), { recursive: true });
    /** @type {[string, string][]} */
    const copies = [[state, packagedApp(state, "Roaming")], [resources, packagedApp(resources, "Local")]];
    for (const [dir, copy] of copies) {
        assert.equal(redirected(dir), `Windows no deja que este programa escriba en ${dir}: lo guarda en ${copy}, la copia `
            + "privada de la app empaquetada desde la que lo ejecutas (como la app de Claude), y Discord no la ve. No se ha "
            + "cambiado nada en Discord. Repite el comando en una PowerShell abierta desde el menú Inicio; esa copia puedes borrarla.");
        assert.deepEqual(readdirSync(dir), [], "the mark is removed");
    }
});

test("win32: what is written under AppData outside a container, or outside AppData, is where Discord sees it", async () => {
    vi.stubEnv("APPDATA", join(home, "AppData", "Roaming"));
    const { redirected } = await win32();
    const state = join(home, "AppData", "Roaming", "agent-chat-bridge");
    // A folder that doesn't exist, so that writing a mark into it would fail.
    const clone = join(home, "agent-chat-bridge", "mod", "dist");
    mkdirSync(state, { recursive: true });
    assert.equal(redirected(state), null, "no app has a private copy: there is no Packages folder");
    mkdirSync(join(home, "Local", "Packages", "Microsoft.Other_8wekyb3d8bbwe"), { recursive: true });
    assert.deepEqual([redirected(state), redirected(clone)], [null, null], "a mark only goes under AppData");
    assert.deepEqual(readdirSync(state), [], "and is removed");
});

test("posix: macOS and Linux keep what is written where it is written, and install Claude Code with its shell script", async () => {
    const posix = await import("../scripts/os/posix.mjs");
    assert.equal(posix.redirected(home), null);
    assert.equal(posix.claudeInstall, "curl -fsSL https://claude.ai/install.sh | bash");
    assert.match((await win32()).claudeInstall, /^irm https:\/\/claude\.ai\/install\.ps1 \| iex, en una PowerShell de 64 bits: .*Sysnative/);
});

test("win32 and linux: Discord can be patched before it has run, by this process, without looking at what runs", async () => {
    for (const system of [await win32(), await linux()]) {
        assert.deepEqual([system.accessBlocked(), system.patchBlocked(), system.runningUnpatched()], [null, null, false]);
        assert.deepEqual([system.handOver(), system.serveStep(), system.writeHint()], [null, false, ""]);
    }
    assert.deepEqual(machine.runs, []);
});

test("win32 and linux: Discord's launcher set to start Phoenix is told, and set back to the classic app; a Phoenix that runs isn't", async () => {
    const systems = /** @type {const} */ ([[await win32(), join(home, "Local", "Discord")], [await linux(), join(home, "config", "discord")]]);
    for (const [system, discord] of systems) {
        assert.equal(system.startsPhoenix(), false);
        mkdirSync(discord, { recursive: true });
        writeFileSync(join(discord, "launcher_settings.toml"), 'distribution = "phoenix"\n');
        assert.deepEqual([system.startsPhoenix(), system.phoenixRunning()], [true, false]);
        system.startClassic();
        assert.equal(readFileSync(join(discord, "launcher_settings.toml"), "utf8"), 'distribution = "app"\n');
        assert.equal(system.startsPhoenix(), false);
    }
    assert.deepEqual(machine.runs, []);
});

test("win32: without LOCALAPPDATA, Discord is looked for under the user's AppData\\Local", async () => {
    vi.stubEnv("LOCALAPPDATA", undefined);
    const discord = join(home, "AppData", "Local", "Discord");
    machine.folders.set(discord, ["app-1.0.0"]);
    assert.equal((await win32()).resources(), join(discord, "app-1.0.0", "resources"));
});

test("win32: pnpm runs through cmd.exe, Discord is ended and started through Update.exe, and tasklist says whether it runs", async () => {
    const system = await win32();
    assert.deepEqual(system.pnpm(["inject"]), ["cmd.exe", ["/d", "/c", "pnpm", "inject"]]);
    machine.stdout.tasklist = "Discord.exe   1234 Console   1   120.000 K\n";
    assert.equal(system.running(), true);
    machine.stdout.tasklist = "INFO: No tasks are running which match the specified criteria.\n";
    assert.equal(system.running(), false);
    system.quit();
    system.open();
    assert.deepEqual(machine.runs, [...Array(2).fill("tasklist /FI IMAGENAME eq Discord.exe /NH"), "taskkill /IM Discord.exe /F",
        `${join(home, "Local", "Discord", "Update.exe")} --processStart Discord.exe`]);
    assert.deepEqual(machine.piped, ["tasklist", "tasklist"]);
    assert.equal(system.logFile("C:\\s"), join("C:\\s", "repatch.log"));
    assert.equal(system.permissionHint, "");
});

test("win32: a notice goes by itself and a question is a message box that names the choice, the text passed apart from the command", async () => {
    const system = await win32();
    assert.equal(system.notify("hecho"), true);
    assert.deepEqual(system.ask("¿Parcheo?", "Cerrar y parchear"), { ok: true, reason: "" });
    machine.answers["powershell.exe"] = false;
    assert.deepEqual(system.ask("¿Parcheo?", "Cerrar y parchear"), { ok: false, reason: "No" });
    assert.deepEqual(machine.texts, ["hecho", "¿Parcheo?\n\nCerrar y parchear?", "¿Parcheo?\n\nCerrar y parchear?"]);
    const box = buttons => "powershell.exe -NoProfile -Command Add-Type -AssemblyName System.Windows.Forms; if ([System.Windows.Forms.MessageBox]::Show("
        + `$env:ACB_TEXT, 'agent-chat-bridge', '${buttons}') -in 'OK','Yes') { exit 0 } else { exit 1 }`;
    const balloon = "powershell.exe -NoProfile -Command $ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Windows.Forms, System.Drawing; "
        + "$icon = New-Object System.Windows.Forms.NotifyIcon; $icon.Icon = [System.Drawing.SystemIcons]::Information; $icon.Visible = $true; "
        + "$icon.ShowBalloonTip(10000, 'agent-chat-bridge', $env:ACB_TEXT, 'Info'); Start-Sleep -Seconds 10; $icon.Dispose()";
    assert.deepEqual(machine.runs, [balloon, box("YesNo"), box("YesNo")]);
    assert.deepEqual(machine.piped, Array(2).fill("powershell.exe"), "a notice that fails says why in the log");
});

test("win32: what needs the user is a message box with Windows' own OK, which stays until closed", async () => {
    const system = await win32();
    assert.deepEqual(system.alert("Falló"), { ok: true, reason: "why" });
    machine.answers["powershell.exe"] = false;
    assert.equal(system.alert("Falló").ok, false);
    assert.deepEqual(machine.texts, ["Falló", "Falló"]);
    assert.deepEqual(machine.runs, Array(2).fill("powershell.exe -NoProfile -Command Add-Type -AssemblyName System.Windows.Forms; "
        + "if ([System.Windows.Forms.MessageBox]::Show($env:ACB_TEXT, 'agent-chat-bridge', 'OK') -in 'OK','Yes') { exit 0 } else { exit 1 }"));
});

const RUN_KEY = "'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'";
/** What PowerShell runs to add or remove the Run value, its name and command passed apart from the commands. */
const SET_RUN = "powershell.exe -NoProfile -Command $ErrorActionPreference = 'Stop'; "
    + `if (-not (Test-Path -Path ${RUN_KEY})) { [void](New-Item -Path ${RUN_KEY} -Force) }; `
    + `Set-ItemProperty -Path ${RUN_KEY} -Name $env:ACB_NAME -Value $env:ACB_VALUE`;
const REMOVE_RUN = "powershell.exe -NoProfile -Command $ErrorActionPreference = 'Stop'; "
    + `if ($null -ne (Get-ItemProperty -Path ${RUN_KEY} -Name $env:ACB_NAME -ErrorAction SilentlyContinue)) `
    + `{ Remove-ItemProperty -Path ${RUN_KEY} -Name $env:ACB_NAME }`;
const hiddenScript = script => `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script}"`;

test("win32: apply runs at once; install writes the script and an hourly hidden task; uninstall removes both", async () => {
    const system = await win32();
    const a = agent();
    system.runApply(a);
    assert.deepEqual(system.installAgent(a), []);
    const run = join(a.state, "repatch-run.ps1");
    assert.equal(readFileSync(run, "utf8"), `Set-Location '${REPO}'\n$env:PATH = '/bin:/it''s'\n`
        + `& 'node' '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON' '/repo/scripts/repatch.mjs' 'run' *>> '${a.log}'\n`);
    assert.deepEqual(system.uninstallAgent(a), []);
    assert.equal(existsSync(run), false);
    assert.deepEqual(machine.runs, ["apply",
        `schtasks /Create /F /SC HOURLY /TN agent-chat-bridge-repatch /TR ${hiddenScript(run)}`, REMOVE_RUN,
        "schtasks /Query /TN agent-chat-bridge-repatch", "schtasks /Delete /F /TN agent-chat-bridge-repatch", REMOVE_RUN]);
    assert.deepEqual(machine.piped, ["schtasks", "powershell.exe", "schtasks", "powershell.exe"], "the create's error is read, to be told");
    assert.deepEqual(machine.values, Array(2).fill(["agent-chat-bridge-repatch", undefined]));
    assert.deepEqual(system.uninstallAgent(a), [], "nothing left to remove is no error");
});

test("win32: where schtasks is blocked, a Run value starts the check at sign-in and every hour after, and says so", async () => {
    const system = await win32();
    machine.answers["schtasks /Create"] = false;
    const a = agent();
    const run = join(a.state, "repatch-run.ps1");
    const signIn = join(a.state, "repatch-signin.ps1");
    assert.deepEqual(system.installAgent(a), ["No se ha podido crear la tarea que comprueba Discord cada hora (schtasks: why); "
        + "el software de seguridad o una directiva de Windows pueden bloquearlo. En su lugar, la comprobación arrancará cada "
        + "vez que inicies sesión en Windows y se repetirá cada hora mientras la sesión siga abierta, empezando en tu próximo "
        + "inicio de sesión."]);
    assert.deepEqual(machine.runs.slice(1), [SET_RUN]);
    assert.deepEqual(machine.values, [["agent-chat-bridge-repatch", hiddenScript(signIn)]]);
    assert.equal(readFileSync(signIn, "utf8"), `while (Test-Path -LiteralPath '${run}') {\n    & '${run}'\n    Start-Sleep -Seconds 3600\n}\n`);
    assert.equal(existsSync(run), true, "the check's script, which the loop runs");
    machine.answers["schtasks /Query"] = false;
    system.uninstallAgent(a);
    assert.deepEqual([existsSync(run), existsSync(signIn), machine.runs.at(-1)], [false, false, REMOVE_RUN]);
    delete machine.answers["schtasks /Create"];
    system.startAtSignIn(a.state);
    system.installAgent(a);
    assert.deepEqual([existsSync(signIn), machine.runs.at(-1)], [false, REMOVE_RUN], "a later install that can create the task drops the fallback");
});

test("win32: install and uninstall fail when schtasks can't create or delete the task; a missing one needs no delete", async () => {
    const system = await win32();
    machine.answers["schtasks /Create"] = false;
    machine.answers["powershell.exe"] = false;
    const a = agent();
    assert.throws(() => system.installAgent(a), {
        message: "schtasks couldn't create agent-chat-bridge-repatch: why; nor could PowerShell write the Run value: why"
    });
    assert.deepEqual(readdirSync(a.state), [], "no script for a check that isn't there");
    assert.equal(system.schedulerHint, "El software de seguridad o una directiva de Windows pueden bloquear schtasks.exe y PowerShell, "
        + "que la preparan: pide que los permitan.");
    assert.throws(() => system.uninstallAgent(agent()), { message: "PowerShell couldn't remove the Run value agent-chat-bridge-repatch: why" });
    machine.answers["powershell.exe"] = true;
    machine.answers["schtasks /Delete"] = false;
    assert.throws(() => system.uninstallAgent(agent()), { message: "schtasks couldn't delete agent-chat-bridge-repatch" });
    machine.answers["schtasks /Query"] = false;
    machine.runs = [];
    assert.deepEqual(system.uninstallAgent(agent()), []);
    assert.deepEqual(machine.runs, ["schtasks /Query /TN agent-chat-bridge-repatch", REMOVE_RUN]);
});

test("win32: from the executable, the task's script runs its repatch command, from no clone", async () => {
    asExecutable();
    const a = agent(["C:\\bin\\agent-chat-bridge.exe", "repatch"]);
    (await win32()).installAgent(a);
    assert.equal(readFileSync(join(a.state, "repatch-run.ps1"), "utf8"),
        `$env:PATH = '/bin:/it''s'\n& 'C:\\bin\\agent-chat-bridge.exe' 'repatch' 'run' *>> '${a.log}'\n`);
});

test("linux: the units go under ~/.config without XDG_CONFIG_HOME, and a session's variables that aren't set stay out", async () => {
    vi.stubEnv("XDG_CONFIG_HOME", undefined);
    for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) vi.stubEnv(name, "");
    const a = agent();
    (await linux()).installAgent(a);
    assert.equal(existsSync(join(home, ".config", "systemd", "user", "agent-chat-bridge-repatch.timer")), true);
    assert.match(readFileSync(join(a.state, "repatch-run.sh"), "utf8"), / PATH='\/bin:\/it'\\''s' exec 'node' /);
});

test("linux: Discord's resources are the newest app folder's in ~/.config/discord, where Discord installs itself", async () => {
    const { resources } = await linux();
    assert.equal(resources(), null, "before Discord's first start");
    const discord = join(home, "config", "discord");
    machine.folders.set(discord, ["Cache", "Discord", "1.0.169", "app-1.0.168", "app-1.0.169"]);
    assert.equal(resources(), join(discord, "app-1.0.169", "resources"));
});

test("linux: Discord is ended with pkill and started detached; notices and questions are notify-send and zenity", async () => {
    const system = await linux();
    system.quit();
    system.open();
    system.notify("hecho");
    assert.deepEqual(system.ask("¿Parcheo?", "Cerrar y parchear", "Ahora no"), { ok: true, reason: "why" });
    machine.answers.zenity = false;
    assert.equal(system.ask("¿Parcheo?", "Cerrar y parchear", "Ahora no").ok, false);
    assert.deepEqual(machine.runs.slice(0, 4), ["pkill -x Discord", "sh -c setsid -f discord >/dev/null 2>&1", "notify-send agent-chat-bridge hecho",
        "zenity --question --title=agent-chat-bridge --text=¿Parcheo? --ok-label=Cerrar y parchear --cancel-label=Ahora no --no-markup"]);
    assert.deepEqual(machine.locales, ["C.UTF-8", "C.UTF-8", "C.UTF-8"], "the desktop tools read accents in any session");
    assert.deepEqual(machine.piped, ["zenity", "zenity"], "only the answer is read; a notice's output goes to the log");
    assert.equal(system.logFile("/s"), join("/s", "repatch.log"));
    assert.equal(system.permissionHint, "");
});

test("linux: what needs the user is a zenity warning that stays until closed; without zenity it says it didn't show, and a question throws", async () => {
    const system = await linux();
    assert.deepEqual(system.alert("Falló", "Aceptar"), { ok: true, reason: "why" });
    machine.answers.zenity = false;
    assert.equal(system.alert("Falló", "Aceptar").ok, false);
    assert.deepEqual(machine.runs, Array(2).fill("zenity --warning --title=agent-chat-bridge --text=Falló --ok-label=Aceptar --no-markup"));
    assert.deepEqual(machine.locales, ["C.UTF-8", "C.UTF-8"]);
    machine.missing = "zenity";
    assert.deepEqual(system.alert("Falló", "Aceptar"), { ok: false, reason: "spawnSync zenity ENOENT" });
    assert.throws(() => system.ask("¿Parcheo?", "Cerrar y parchear", "Ahora no"), { message: "spawnSync zenity ENOENT" });
});

test("linux: the user can write their own Discord folder, so apply runs at once, and pnpm runs as it is", async () => {
    const system = await linux();
    assert.deepEqual(system.pnpm(["inject"]), ["pnpm", ["inject"]]);
    system.runApply(agent());
    assert.deepEqual(machine.runs, ["apply"]);
});

test("linux: install writes the script, with the desktop session dialogs need, and the units, and enables them", async () => {
    vi.stubEnv("DISPLAY", ":0");
    vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
    vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus");
    vi.stubEnv("XDG_RUNTIME_DIR", "/run/user/1000");
    const system = await linux();
    const a = agent();
    assert.deepEqual(system.installAgent(a), []);
    assert.equal(readFileSync(join(a.state, "repatch-run.sh"), "utf8"), `cd '${REPO}' && PATH='/bin:/it'\\''s' DISPLAY=':0' WAYLAND_DISPLAY='wayland-0' `
        + "XDG_RUNTIME_DIR='/run/user/1000' DBUS_SESSION_BUS_ADDRESS='unix:path=/run/user/1000/bus' exec 'node' "
        + `'--disable-warning=MODULE_TYPELESS_PACKAGE_JSON' '/repo/scripts/repatch.mjs' 'run' >> '${a.log}' 2>&1\n`);
    const units = join(home, "config", "systemd", "user");
    assert.equal(readFileSync(join(units, "agent-chat-bridge-repatch.service"), "utf8"), "[Unit]\nDescription=agent-chat-bridge: re-patch "
        + `Discord and offer new releases\n\n[Service]\nType=oneshot\nExecStart=/bin/sh '${join(a.state, "repatch-run.sh")}'\n`);
    assert.equal(readFileSync(join(units, "agent-chat-bridge-repatch.timer"), "utf8"), "[Unit]\nDescription=agent-chat-bridge: hourly check\n\n"
        + "[Timer]\nOnStartupSec=2min\nOnUnitActiveSec=1h\n\n[Install]\nWantedBy=timers.target\n");
    assert.deepEqual(machine.runs, ["systemctl --user daemon-reload", "systemctl --user enable --now agent-chat-bridge-repatch.timer"]);
});

test("linux: from the executable, the script runs its repatch command, from no clone", async () => {
    vi.stubEnv("DISPLAY", "");
    asExecutable();
    const a = agent(["/home/u/.local/bin/agent-chat-bridge", "repatch"]);
    (await linux()).installAgent(a);
    assert.match(readFileSync(join(a.state, "repatch-run.sh"), "utf8"), /^PATH='\/bin:\/it'\\''s' (\w+='[^']*' )*exec '\/home\/u\/.local\/bin\/agent-chat-bridge' 'repatch' 'run' >> /);
});

test("linux: install fails when systemctl does; uninstall disables and removes the units and the script", async () => {
    const system = await linux();
    const a = agent();
    machine.answers["systemctl --user enable --now agent-chat-bridge-repatch.timer"] = false;
    assert.throws(() => system.installAgent(a), { message: "systemctl --user enable --now agent-chat-bridge-repatch.timer failed" });
    machine.runs = [];
    assert.deepEqual(system.uninstallAgent(a), []);
    assert.deepEqual(system.uninstallAgent(a), [], "nothing left to remove is no error");
    const units = join(home, "config", "systemd", "user");
    assert.deepEqual(["service", "timer"].map(name => join(units, `agent-chat-bridge-repatch.${name}`)).concat(join(a.state, "repatch-run.sh")).filter(existsSync), []);
    assert.deepEqual(machine.runs, Array(2).fill(["systemctl --user disable --now agent-chat-bridge-repatch.timer", "systemctl --user daemon-reload"]).flat());
});
