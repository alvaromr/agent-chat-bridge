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

/**
 * Has the helper app do a step, where this process can't read Discord's folder, and repeats what it said: whether it
 * went well, with the exit code set if not, or null where this process has to do the step itself. `access` only asks
 * whether the helper can read the folder.
 * @param {"access" | "inject" | "uninject" | "check-discord" | "uninstall" | "run" | "apply"} step
 */
export function handOver(step) {
    const answer = system.handOver(agent(), step);
    if (!answer) return null;
    if (answer.stdout) console.log(answer.stdout.trimEnd());
    if (answer.stderr) console.error(answer.stderr.trimEnd());
    if (!answer.ok) process.exitCode = 1;
    return answer.ok;
}
