// How the scripts run a command, the same on every system: from the clone, if they run from one, with its output into
// the log unless they read it, and a failure to start it as an error.
import { spawnSync } from "node:child_process";

import { REPO } from "../bundle.mjs";

/** How a command went. @typedef {ReturnType<typeof exec>} Result */

/**
 * Runs a command; its output goes to the log, unless it is captured, and only then are stdout and stderr read. With a
 * `timeout`, a command still running after that many milliseconds is ended and fails, saying so in its stderr: what
 * waits on the network gets one, since a connection that stops answering, as one cut while the computer sleeps, would
 * otherwise hold the scheduled check forever, and the scheduler starts no other while it runs.
 * @param {string} command
 * @param {string[]} args
 * @param {boolean} [capture]
 * @param {{ env?: Record<string, string>, timeout?: number | undefined }} [options] `env`: variables added to the
 * script's own
 */
export function exec(command, args, capture = false, { env, timeout } = {}) {
    const result = spawnSync(command, args, {
        cwd: REPO ?? undefined,
        encoding: "utf8",
        stdio: capture ? "pipe" : "inherit",
        timeout,
        ...env ? { env: { ...process.env, ...env } } : {}
    });
    const timedOut = /** @type {NodeJS.ErrnoException | undefined} */ (result.error)?.code === "ETIMEDOUT";
    if (result.error && !timedOut) throw result.error;
    const stderr = timedOut ? `${result.stderr ?? ""}${command} ended: no answer in ${timeout} ms\n` : result.stderr;
    return { ok: result.status === 0, stdout: result.stdout, stderr };
}

/**
 * A command's captured output, or an error when it fails; `timeout` as in `exec`.
 * @param {string} command
 * @param {string[]} args
 * @param {number} [timeout]
 */
export function output(command, args, timeout = undefined) {
    const result = exec(command, args, true, { timeout });
    if (!result.ok) throw new Error(`${command} failed: ${result.stderr.trim()}`);
    return result.stdout.trim();
}
