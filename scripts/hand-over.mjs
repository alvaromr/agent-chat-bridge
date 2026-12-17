// What the scheduled check and macOS's helper app need to know of this install, and the steps that app does for this
// process where macOS keeps it out of Discord's folder (scripts/os/darwin.mjs): the patcher's (scripts/inject.mjs), the
// check's (scripts/repatch.mjs) and the CLI's own commands' (scripts/install.mjs).
import { fileURLToPath } from "node:url";

import { INSTALLED, STATE } from "./bundle.mjs";
import { system } from "./os/index.mjs";

export const LOG = system.logFile(STATE);

/**
 * `command` runs the re-patch's commands (scripts/repatch.mjs), as the executable's `repatch` or as the clone's script
 * on the Node of the PATH.
 */
export const agent = () => ({
    state: STATE,
    command: INSTALLED
        ? [process.execPath, "repatch"]
        : ["node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", fileURLToPath(new URL("repatch.mjs", import.meta.url))],
    path: process.env.PATH ?? "",
    log: LOG
});

/** What the helper app does for another program. @typedef {"access" | "inject" | "uninject" | "check-discord" | "uninstall" | "run" | "apply"} Step */

const MINUTE_MS = 60_000;
/** The scheduled check's steps: no one waits for them at a terminal, and they tell the user what they need in dialogs. */
export const unattended = (/** @type {Step} */ step) => step === "run" || step === "apply";
/**
 * How long a step gets. Most take seconds, but macOS may first ask the user something about the helper app.
 * `check-discord` opens thousands of files of Discord's HTTP cache, which takes longer where macOS checks each one. The
 * unattended ones wait for dialogs, which may stay open over a weekend.
 */
export function stepWait(/** @type {Step} */ step) {
    if (unattended(step)) return 3 * 24 * 60 * MINUTE_MS;
    return (step === "check-discord" ? 15 : 5) * MINUTE_MS;
}
/** How much earlier than whoever waits for it the helper app ends a step, so that its answer says what it was doing. */
export const ANSWER_MARGIN_MS = 30_000;

/**
 * Has the helper app do a step, where this process can't read Discord's folder, and repeats what it said: whether it
 * went well, with the exit code set if not, or null where this process has to do the step itself. `access` only asks
 * whether the helper can read the folder.
 * @param {Step} step
 */
export function handOver(step) {
    const answer = system.handOver(agent(), step, { wait: stepWait(step), unattended: unattended(step) });
    if (!answer) return null;
    if (answer.stdout) console.log(answer.stdout.trimEnd());
    if (answer.stderr) console.error(answer.stderr.trimEnd());
    if (!answer.ok) process.exitCode = 1;
    return answer.ok;
}
