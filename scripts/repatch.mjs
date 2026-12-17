// Re-patches Discord after an update replaces it (AGENTS.md, «When Discord updates»), and offers each new release.
// `install` schedules `run` on this system (scripts/os/: at login, when Discord changes where the system can watch it,
// and hourly); `uninstall` removes it. `run` first checks the new Discord with `check-discord` and, in a clone, a clean
// tree (the review of a re-patch without changes, AGENTS.md «Review»). Then a closed Discord is patched with no
// question, and an open one on the user's one yes, since closing it can cut a call: `run` quits it, starts the new
// version once unpatched where the system needs it (macOS) and checks it again, and has `apply` patch it, with the
// rights patching needs on that system: it rebuilds mod/dist/ (in the release's executable, unpacks it), patches
// Discord and reopens it. In a clone those steps are pnpm's scripts, and in the executable its own commands.
// Before that, where Discord's servers had its launcher start Phoenix, where the patch can't work, `run` has it start the
// classic app again, if the user wants it (scripts/keep-classic.mjs).
// `run` also offers each new release once (README, «Update»). To the executable, from GitHub's releases: on a yes it
// downloads the system's executable, installs it only with a valid signature by the release key, and reloads Discord
// the same way. To a clone installed at a release tag, from its remote: on a yes it checks the new tag out and sets it
// up. A development clone is never touched.
// Where macOS keeps this program out of Discord's folder, its helper app does `run` and `apply` (scripts/hand-over.mjs).
import { verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { executableName, INSTALLED, STATE, unpack, UV, VERSION } from "./bundle.mjs";
import { accessBlocked, discordRunning, discordVersion, original, patchBlocked, resources } from "./discord-app.mjs";
import { agent as scheduledAgent, ANSWER_MARGIN_MS, handOver, LOG, stepWait, unattended as isUnattended } from "./hand-over.mjs";
import { keepClassic, openDiscord } from "./keep-classic.mjs";
import { exec, output } from "./os/exec.mjs";
import { system } from "./os/index.mjs";
import { ANSWER_WAIT_MS, download, latestRelease } from "./release-feed.mjs";
import { RELEASE_KEY } from "./release-key.mjs";
import { setUpDictation } from "./setup-dictation.mjs";
import { isNewer, newest, versionOf } from "./versions.mjs";

/** The last Discord version seen patched: without the patch later, it was removed by hand (`pnpm uninject`) and stays so. */
const SEEN = join(STATE, "repatch-seen-version");
/** The last version asked about: it asks once per version, and after a no waits for Discord to be closed. */
const ASKED = join(STATE, "repatch-asked-version");
/** The last thing that keeps a version from being patched the user was told, so each is told once. */
const TOLD = join(STATE, "repatch-told");
/** What TOLD keeps while the check can't read Discord's folder, nor so its version. */
const NO_ACCESS = "access";
/** Left for `apply` when Discord was closed, so that it stays closed. */
const KEEP_CLOSED = join(STATE, "repatch-keep-closed");
/** The last release offered: it offers each one once. */
const RELEASE_SEEN = join(STATE, "update-seen-release");

/** An update rewrites the app for a while, and a Discord just started loads for a while: the check waits for either. */
const SETTLE_MS = 30_000;
/** How long Discord gets to quit before the re-patch gives up. */
const QUIT_WAIT_MS = 30_000;
const POLL_MS = 1_000;
/** How long a new version gets to start. */
const START_WAIT_MS = 120_000;
/** How many times Discord is started, at most, to get its newest version to run: another can come during the first. */
const MAX_STARTS = 3;
/** A release's notes in the dialog, cut to what a dialog shows. */
const MAX_NOTES = 800;

/** The command that runs a step by hand, as the user types it: the executable's, or the clone's pnpm script. */
const CLI = INSTALLED ? "agent-chat-bridge" : "pnpm";

/** What the user reads, in a dialog or a notification. */
const TEXT = {
    usage: INSTALLED ? "Uso: agent-chat-bridge repatch install|uninstall|run|apply" : "Uso: node scripts/repatch.mjs install|uninstall|run|apply",
    installed: "Instalado: al actualizarse Discord, se volverá a parchear, y si está abierto se te preguntará antes. Al salir una "
        + `versión nueva de agent-chat-bridge, se te preguntará si instalarla. El registro está en ${LOG}.`,
    uninstalled: "Desinstalado: Discord ya no se vuelve a parchear tras actualizarse.",
    question: version => `Discord se ha actualizado a ${version} y ha perdido el parche de agent-chat-bridge, que encaja con el `
        + "código nuevo. ¿Lo pongo? Discord se cerrará y se volverá a abrir; si estás en una llamada, se cortará. Si ahora no, lo "
        + "haré cuando tengas Discord cerrado.",
    questionPending: version => `Discord se ha actualizado a ${version} y ha perdido el parche de agent-chat-bridge, que encaja `
        + "con el código nuevo. ¿Lo pongo? Discord se cerrará y se volverá a abrir dos veces en un par de minutos, porque la "
        + "versión nueva tiene que arrancar una vez sin el parche; si estás en una llamada, se cortará. Te avisaré al terminar. "
        + "Si ahora no, lo haré cuando la versión nueva haya arrancado y tengas Discord cerrado.",
    later: "Ahora no",
    ok: "Aceptar",
    repatch: "Cerrar y parchear",
    dirty: version => `Discord se ha actualizado a ${version} y ha perdido el parche, pero el repo tiene cambios sin commit. `
        + "Cuando no los tenga, seguiré yo.",
    checkFailed: version => `Discord se ha actualizado a ${version} y el parche ya no encaja con su código, así que funciona `
        + "sin los plugins. "
        + (INSTALLED
            ? "Una versión nueva de agent-chat-bridge lo adaptará, y se te ofrecerá aquí."
            : `Mira ${LOG} y adapta mod/ (AGENTS.md, «When Discord updates»): cuando encaje, seguiré yo.`),
    checkUnfinished: version => `Discord se ha actualizado a ${version} y ha perdido el parche, pero no he podido comprobar si `
        + `encaja con su código: ${CLI} check-discord no ha terminado a tiempo. Lo intentaré otra vez en una hora. Mira ${LOG}.`,
    stepUnfinished: (step, ms) => `${CLI} ${step} no ha terminado en ${Math.floor(ms / 60_000)} minutos, así que lo he parado. Mira ${LOG}.`,
    noAccess: "El sistema no deja leer la carpeta de Discord, así que no puedo volver a poner el parche cuando Discord se "
        + `actualice. Ejecuta ${CLI} inject en tu terminal: te dirá qué permiso falta.`,
    notStarted: version => `Discord ${version} no ha llegado a arrancar, así que no le he puesto el parche. Ábrelo: cuando haya `
        + "arrancado y lo tengas cerrado, lo haré.",
    stillRunning: "Discord no se ha cerrado, así que no le he puesto el parche. Lo haré cuando lo tengas cerrado.",
    updateWaits: "La versión nueva de agent-chat-bridge está instalada, pero Discord no se ha cerrado y sigue con la anterior. "
        + `Ciérralo y ejecuta ${CLI} repatch apply.`,
    updateNoAccess: "La versión nueva de agent-chat-bridge está instalada, pero el sistema no deja que la comprobación lea la "
        + "carpeta de Discord, así que falta ponerla en Discord: ciérralo y ejecuta "
        + `${INSTALLED ? "agent-chat-bridge install" : "pnpm inject"} en tu terminal.`,
    updatePhoenix: "La versión nueva de agent-chat-bridge está instalada, pero Discord se abre en Phoenix, su app nueva, en la que los "
        + "plugins no funcionan. Si quieres volver al Discord clásico, con los plugins, cierra Discord y ejecuta "
        + `${INSTALLED ? "agent-chat-bridge install" : "pnpm inject"} en tu terminal.`,
    phoenixAgain: "Discord se ha abierto en Phoenix, su app nueva, donde los plugins no funcionan, porque ha vuelto a elegirla para tu "
        + "cuenta. Ya he hecho que la próxima vez se abra en el clásico. ¿Lo reinicio ahora? Si estás en una llamada, se cortará.",
    restart: "Reiniciar Discord",
    phoenixStays: "Discord no se ha cerrado, así que sigue como estaba. Cuando lo cierres y lo abras, saldrá el clásico.",
    failed: step => [`No se ha podido volver a parchear Discord: ha fallado ${CLI} ${step}. Mira ${LOG}.`, system.permissionHint]
        .filter(Boolean).join(" "),
    done: version => `Discord ${version} vuelve a estar parcheado.`,
    update: (current, latest, notes) => `Hay una versión nueva de agent-chat-bridge: ${latest.slice(1)} (tienes la `
        + `${current.slice(1)}).\n\n${notes}\n\n¿La instalo? `
        + (accessBlocked()
            ? "Luego tendrás que terminar tú con un comando, que te diré, porque el sistema no deja que la comprobación lea "
            + "la carpeta de Discord."
            : system.startsPhoenix()
                ? "Discord no se cerrará: se abre en Phoenix, donde los plugins no funcionan."
                : "Discord se cerrará y se volverá a abrir; si estás en una llamada, se cortará."),
    install: "Instalar",
    updateFailed: (latest, current) => `No se ha podido instalar la versión ${latest.slice(1)}: ha fallado su instalación. `
        + `Sigues con la ${current.slice(1)}. Mira ${LOG}.`,
    unsigned: (latest, current) => `La versión ${latest.slice(1)} de agent-chat-bridge no lleva una firma válida, así que `
        + `no la he instalado. Sigues con la ${current.slice(1)}.`,
    crashed: `La comprobación del parche de Discord ha fallado. Mira ${LOG}.`,
    notScheduled: (/** @type {string} */ reason) => [
        `No se ha podido programar la comprobación periódica: ${reason}`,
        system.schedulerHint,
        "Sin ella, cada vez que Discord se actualice perderá el parche, y con él los plugins, hasta que lo cierres y "
        + `ejecutes ${CLI} inject; y no se te ofrecerán las versiones nuevas de agent-chat-bridge (README, «Update»). `
        + `Cuando se pueda, repite ${INSTALLED ? "agent-chat-bridge install" : "pnpm repatch install"}.`
    ].filter(Boolean).join("\n")
};

/** Runs pnpm the way this system runs it. */
const pnpm = (/** @type {string[]} */ args) => exec(...system.pnpm(args));
/** Runs a step that both have: the clone's pnpm script, or the executable's command of the same name. */
function step(/** @type {string[]} */ args, capture = false, timeout = /** @type {number | undefined} */ (undefined)) {
    const [command, words] = INSTALLED ? /** @type {[string, string[]]} */ ([process.execPath, args]) : system.pnpm(args);
    return exec(command, words, capture, { timeout });
}

/** Why check-discord doesn't let Discord `version` be patched, with what the user reads, or null when the patch fits it. */
function checkProblem(/** @type {string} */ version) {
    const wait = stepWait("check-discord");
    const { ok, timedOut } = step(["check-discord"], false, wait);
    if (timedOut) console.log(`check-discord ended: not done in ${wait} ms`);
    if (ok) return null;
    return timedOut ? { reason: "check unfinished", text: TEXT.checkUnfinished(version) } : { reason: "check", text: TEXT.checkFailed(version) };
}

/** Whether the user chose `yes`. «Ahora no», or a dialog that couldn't show, is a no, and the log says which. */
function ask(question, yes) {
    const answer = system.ask(question, yes, TEXT.later);
    if (!answer.ok) console.log(`Declined: ${answer.reason}`);
    return answer.ok;
}

/**
 * Tells the user something that needs them, in a dialog that stays until they close it: a notification is easy to
 * miss. Where no dialog shows, the notification and the log say it instead.
 */
function alert(text) {
    const shown = system.alert(text, TEXT.ok);
    if (shown.ok) return;
    console.log(`Dialog not shown or closed: ${shown.reason}`);
    system.notify(text);
}

/** What `file` keeps, or null before it keeps anything. */
const noted = (/** @type {string} */ file) => existsSync(file) ? readFileSync(file, "utf8") : null;

function note(/** @type {string} */ file, /** @type {string} */ value) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
}

/** Whether `value` is new to `file`, which then keeps it: what asks or tells once. */
function firstSeen(file, value) {
    const seen = noted(file) === value;
    note(file, value);
    return !seen;
}

/** Tells the user what keeps a Discord version from being patched, once for each `reason`. */
function tellOnce(version, reason, text) {
    if (firstSeen(TOLD, `${version} ${reason}`)) alert(text);
}

/** Waits until `done`, for `ms` at most; whether it was. */
async function until(done, ms) {
    for (let waited = 0; !done(); waited += POLL_MS) {
        if (waited >= ms) return false;
        await sleep(POLL_MS);
    }
    return true;
}

/** Quits Discord if it runs; whether it is closed. */
async function quit() {
    if (discordRunning()) system.quit();
    return until(() => !discordRunning(), QUIT_WAIT_MS);
}

const isPatched = () => existsSync(original());

/**
 * What the check and the scheduler need to know of this install, and how to patch where that takes no other app's
 * rights. The executable's `apply` runs the one on disk, which after an update is the new one, with the files it carries.
 */
const agent = () => ({
    ...scheduledAgent(),
    apply: INSTALLED ? () => void exec(process.execPath, ["repatch", "apply"]) : apply
});

/**
 * Starts the newest version once without the patch, so that the system lets it be patched (scripts/os/darwin.mjs), and
 * leaves Discord open in it; whether it got there, and if not the user knows why.
 */
async function startUnpatched(stillRunning) {
    for (let start = 0; start < MAX_STARTS; start++) {
        if (!await quit()) {
            alert(stillRunning);
            return false;
        }
        openDiscord();
        await until(() => !patchBlocked(), START_WAIT_MS);
        await sleep(SETTLE_MS);
        if (!patchBlocked()) return true;
        if (!discordRunning()) break; // the system ended it: starting it again would only repeat that
    }
    alert(TEXT.notStarted(discordVersion()));
    return false;
}

/**
 * Quits Discord and has `apply` patch it, after the new version's first start and another check where it hasn't run
 * yet. A Discord that was closed stays closed afterwards. `stillRunning` is what the user reads if it doesn't quit.
 */
async function repatch(stillRunning) {
    const keepClosed = !discordRunning();
    if (patchBlocked()) {
        if (!await startUnpatched(stillRunning)) return;
        const version = discordVersion();
        const problem = checkProblem(version);
        if (problem) {
            note(TOLD, `${version} ${problem.reason}`); // told here, as the user waits for it, and not again by the next checks
            alert(problem.text);
            return;
        }
    }
    if (!await quit()) {
        alert(stillRunning);
        return;
    }
    if (keepClosed) note(KEEP_CLOSED, "");
    else rmSync(KEEP_CLOSED, { force: true });
    system.runApply(agent());
}

/**
 * The files the patch loads, made anew: built in a clone, unpacked from the executable, with Dictation's packages
 * installed again where they were, as a new release's uv.lock may pin others.
 */
function refresh() {
    if (!INSTALLED) return pnpm(["build"]).ok;
    unpack();
    const worker = join(STATE, "dictation", "worker");
    return !existsSync(join(worker, ".venv")) || setUpDictation(UV, worker, false) === 0;
}

/**
 * Refresh, patch, reopen Discord unless it was closed, and say how it went; on macOS the helper app runs it, with its
 * permission.
 */
function apply() {
    const keepClosed = existsSync(KEEP_CLOSED);
    rmSync(KEEP_CLOSED, { force: true });
    const failed = !refresh() ? (INSTALLED ? "install --dictation" : "build") : !step(["inject"]).ok ? "inject" : null;
    // Before Discord opens, as its updater may then bring another version.
    const version = failed ? null : discordVersion();
    if (!keepClosed) openDiscord();
    if (version) {
        note(SEEN, version);
        system.notify(TEXT.done(version));
    } else if (keepClosed) tellOnce(accessBlocked() ? NO_ACCESS : discordVersion(), failed, TEXT.failed(failed)); // each check tries it again
    else alert(TEXT.failed(failed));
}

/** Patches a Discord that lost the patch: closed, at once; open, if the user says yes, once per version. */
async function checkPatch() {
    if (accessBlocked()) {
        console.log("Discord's folder can't be read: the system denies it");
        if (firstSeen(TOLD, NO_ACCESS)) alert(TEXT.noAccess);
        return;
    }
    if (noted(TOLD) === NO_ACCESS) rmSync(TOLD); // so that it is told again if it comes back
    const restart = leavePhoenix();
    if (restart === null) return;
    const repatched = await patchLost(restart);
    if (restart && !repatched) await reopen();
}

/**
 * Keeps the classic app where the launcher was set to start Phoenix, as the user said or says now
 * (scripts/keep-classic.mjs): whether Discord is to be restarted into it, with the user's yes, or null when they leave
 * Phoenix there, and there is nothing to patch.
 */
function leavePhoenix() {
    const { result, reason } = keepClassic({ again: false });
    if (result === "classic") return false;
    if (result === "declined") {
        console.log(`Discord's launcher starts Phoenix, and the user leaves it${reason === undefined ? "" : `: ${reason}`}`);
        return null;
    }
    console.log("Discord's launcher was set to start Phoenix: it starts the classic app again");
    if (result === "accepted") return discordRunning();
    // The earlier yes doesn't cover a call being cut now.
    return system.phoenixRunning() && (ask(TEXT.phoenixAgain, TEXT.restart) || null);
}

/** Restarts Discord, which the launcher now opens in the classic app. */
async function reopen() {
    if (await quit()) openDiscord();
    else alert(TEXT.phoenixStays);
}

/**
 * Patches a Discord that lost the patch; whether it got to it, which reopens Discord. With `agreed`, the user has
 * already said yes to Discord being closed and opened again.
 */
async function patchLost(/** @type {boolean} */ agreed) {
    if (!system.resources()) {
        console.log("Discord is not installed");
        return false;
    }
    if (!isPatched()) await sleep(SETTLE_MS);
    const version = discordVersion();
    if (isPatched()) {
        note(SEEN, version);
        return false;
    }
    if (noted(SEEN) === version) return false; // removed by hand
    const pending = patchBlocked();
    // Closed, it starts into the new version when the user opens it, and running patched it needs nothing yet.
    if (pending && !agreed && !system.runningUnpatched()) {
        console.log(`Discord ${version} lost the patch, and waits to start unpatched before it is patched`);
        return false;
    }
    if (noted(ASKED) === version && !agreed && discordRunning()) return false;
    console.log(`Discord ${version} lost the patch`);
    // The executable's files are the release's as it was signed: only a clone can have changes of its own.
    if (!INSTALLED && output("git", ["status", "--porcelain"])) {
        tellOnce(version, "dirty", TEXT.dirty(version));
        return false;
    }
    const problem = checkProblem(version);
    if (problem) {
        tellOnce(version, problem.reason, problem.text);
        return false;
    }
    // It may have been patched by hand, or opened, during the check, and patched while the question was open.
    if (isPatched()) return false;
    const question = pending ? TEXT.questionPending : TEXT.question;
    if (!agreed && discordRunning() && !(firstSeen(ASKED, version) && ask(question(version), TEXT.repatch))) return false;
    if (isPatched()) return false;
    await repatch(TEXT.stillRunning);
    return true;
}

/**
 * Has Discord load the release just installed, or tells the user how to, where the check can't read its folder or they
 * left Phoenix there.
 */
async function loadUpdate() {
    if (accessBlocked()) alert(TEXT.updateNoAccess);
    else if (system.startsPhoenix()) alert(TEXT.updatePhoenix);
    else await repatch(TEXT.updateWaits);
}

/** A release tag's x.y.z as numbers, or null for any other tag. @param {string} tag */
const release = tag => versionOf(tag, "v");

/** Whether `tag` is a release newer than `current`, the tag of the one installed. @param {string} tag @param {string} current */
function comesAfter(tag, current) {
    const version = release(tag);
    return !!version && isNewer(version, /** @type {[number, number, number]} */ (release(current)));
}

/** The newest release tag on the remote, or null when it can't be listed (offline, say), which only the log notes. */
function latestTag() {
    const listed = exec("git", ["ls-remote", "--tags", "--refs", "origin", "v*"], true, { timeout: ANSWER_WAIT_MS });
    if (!listed.ok) {
        console.log(`Releases not checked: ${listed.stderr.trim()}`);
        return null;
    }
    // Stryker disable next-line StringLiteral: a line without a tag, as the last empty one, is no release either way.
    return newest(listed.stdout.split("\n").map(line => line.split("refs/tags/")[1] ?? ""), "v");
}

/** Offers a release newer than the clean release tag the clone is at, once; on a yes, installs it and reloads Discord. */
async function checkUpdate() {
    if (INSTALLED) return checkRelease();
    // Off a tag, git describe fails and prints nothing on stdout: no release.
    const current = exec("git", ["describe", "--tags", "--exact-match", "--match", "v*", "HEAD"], true).stdout.trim();
    // Only a clone installed at a release, as it was left: a development clone, or local changes, stay as they are.
    if (!release(current) || output("git", ["status", "--porcelain"])) return;
    const latest = latestTag();
    if (!latest || !comesAfter(latest, current)) return;
    if (!firstSeen(RELEASE_SEEN, latest)) return;
    // The tag's objects only: nothing of it runs before the user's yes.
    output("git", ["fetch", "--no-tags", "origin", `refs/tags/${latest}:refs/tags/${latest}`], ANSWER_WAIT_MS);
    const notes = output("git", ["tag", "--list", "--format=%(contents:body)", latest]);
    if (!ask(TEXT.update(current, latest, shownNotes(notes)), TEXT.install)) return;
    console.log(`Updating ${current} to ${latest}`);
    output("git", ["checkout", "--quiet", latest]);
    if (setUp()) {
        await loadUpdate();
        return;
    }
    output("git", ["checkout", "--quiet", current]);
    setUp();
    alert(TEXT.updateFailed(latest, current));
}

/**
 * The release checked out installed and built. The install comes first: pnpm refuses to run a script while the
 * dependencies differ from the lockfile, as a new release's may.
 */
const setUp = () => pnpm(["install", "--frozen-lockfile"]).ok && pnpm(["bootstrap"]).ok;

/** A release's notes, from the changelog's Markdown to the plain text a dialog shows, cut to what it fits. */
function shownNotes(markdown) {
    const notes = markdown
        .replaceAll("\n  ", " ") // a list item wrapped onto the next line joins it
        .replace(/^### (.+)/gm, "$1:") // `.` stops at the line's end
        .replace(/^- /gm, "• ")
        .replaceAll("`", "");
    return notes.length > MAX_NOTES ? `${notes.slice(0, MAX_NOTES)}…` : notes;
}

/**
 * Offers a release newer than this executable, once, if it has this system's executable; on a yes, downloads it and
 * its signature, swaps it in only if the release key signed it, and reloads Discord, which `apply` of the new one does.
 */
async function checkRelease() {
    // Windows keeps the executable that ran the last update until it ends: it goes now.
    rmSync(`${process.execPath}.old`, { force: true });
    const current = `v${VERSION}`;
    const latest = await latestRelease();
    if (!latest || !comesAfter(latest.tag, current)) return;
    const name = executableName(process.platform, process.arch);
    const [url, signatureUrl] = [latest.files[name], latest.files[`${name}.sig`]];
    if (!url || !signatureUrl) {
        console.log(`${latest.tag} has no ${name} and its signature`);
        return;
    }
    if (!firstSeen(RELEASE_SEEN, latest.tag)) return;
    if (!ask(TEXT.update(current, latest.tag, shownNotes(latest.notes)), TEXT.install)) return;
    console.log(`Updating ${current} to ${latest.tag}`);
    const [executable, signature] = await Promise.all([download(url), download(signatureUrl)]);
    if (!verify(null, executable, RELEASE_KEY, signature)) {
        alert(TEXT.unsigned(latest.tag, current));
        return;
    }
    replaceExecutable(executable);
    await loadUpdate();
}

/** Puts the new executable where this one is: elsewhere a rename replaces it at once; Windows lets a running one be renamed, not replaced. */
function replaceExecutable(executable) {
    const path = process.execPath;
    writeFileSync(`${path}.new`, executable, { mode: 0o755 });
    if (process.platform === "win32") renameSync(path, `${path}.old`);
    renameSync(`${path}.new`, path);
}

/** What the scheduler runs: the patch after a Discord update, then a new release. */
async function run() {
    await checkPatch();
    await checkUpdate();
}

function install() {
    // The check watches an installed Discord: none fails here, saying so. A folder that can't be read is there.
    if (!accessBlocked()) resources();
    mkdirSync(STATE, { recursive: true });
    // The scheduler runs outside the program that installs it, so it must see what the install writes there.
    const hidden = system.redirected(STATE);
    if (hidden) throw new Error(hidden);
    /** @type {string[]} */
    let steps;
    try {
        steps = system.installAgent(agent());
    } catch (err) {
        // The patch is in place, so the user reads what a missing check costs, not a stack trace.
        console.error(TEXT.notScheduled(/** @type {Error} */ (err).message));
        process.exitCode = 1;
        return false;
    }
    for (const text of [TEXT.installed, ...steps]) console.log(text);
    return true;
}

function uninstall() {
    for (const text of [TEXT.uninstalled, ...system.uninstallAgent(agent())]) console.log(text);
}

/** Runs what the user doesn't watch: a failure reaches them in a dialog, and the log keeps the cause. */
async function unattended(task) {
    try {
        await task();
    } catch (err) {
        alert(TEXT.crashed);
        throw err;
    }
}

const log = (/** @type {string} */ text) => console.log(`${new Date().toISOString()} ${text}`);

/**
 * What macOS's helper app does for the program that handed it a step (scripts/hand-over.mjs). The unattended steps
 * write to the log as they go; of the others, whose output is the answer, the log notes the start and how it ended, so
 * that one that never answers leaves a trace.
 * @param {import("./hand-over.mjs").Step} name
 * @returns {import("./os/exec.mjs").Answer}
 */
function helperStep(name) {
    const wait = stepWait(name) - ANSWER_MARGIN_MS;
    if (isUnattended(name)) return step(["repatch", name], false, wait);
    log(`${name}: started`);
    const answer = name === "access" ? askAccess() : answered(name, wait);
    log(answer.ok ? `${name}: done` : `${name}: failed\n${answer.stdout}${answer.stderr}`);
    return answer;
}

function askAccess() {
    const blocked = accessBlocked();
    return { ok: !blocked, stdout: "", stderr: blocked ?? "" };
}

/** Runs a step for its answer, which says so when the step didn't end in `wait` ms. */
function answered(/** @type {string} */ name, /** @type {number} */ wait) {
    const { ok, stdout, stderr, timedOut } = step([name], true, wait);
    return { ok, stdout, stderr: timedOut ? TEXT.stepUnfinished(name, wait) : stderr };
}

/** The command line: install, uninstall, run or apply. Exported for its test. */
export async function main(command = process.argv[2]) {
    if (command === "install") return install();
    if (command === "uninstall") return uninstall();
    if (command === "apply" && system.serveStep(helperStep)) return;
    if (command === "run") return unattended(() => handOver("run") ?? run());
    if (command === "apply") return unattended(() => handOver("apply") ?? apply());
    console.error(TEXT.usage);
    process.exitCode = 2;
}

// Run as a command, not when test/ imports it.
// Stryker disable next-line all: only a run of the command reaches it, never the tests (and, for that, not the coverage).
// Not awaited, so a bundler can take this module into the executable's script, which has no top-level await: a
// failure still ends the run with its error and exit code 1, as an unhandled rejection does.
/* v8 ignore next */ if (import.meta.main) main();
