// Main-process side shared by every plugin that talks to Claude, behind the runClaude IPC handler of mod/src/main.ts.
// Any page script can call that handler, so nothing the renderer sends picks the binary, flags or tools.
import { execFile } from "child_process";
import type { IpcMainInvokeEvent } from "electron";
import { mkdtemp, rm } from "fs/promises";
import { homedir, tmpdir } from "os";
import { join, posix, win32 } from "path";

/**
 * Where Claude Code's native installer puts claude, and the least environment it runs with, on each system. macOS and
 * Windows are tested; Linux follows the installer's documented path, untested. The paths are `platform`'s, whatever
 * system this runs on. `agent-chat-bridge install` checks it there (scripts/install.mjs).
 */
export function claudeProcess(platform: string, env: NodeJS.ProcessEnv, home: string, tmp: string) {
    if (platform === "win32") {
        return {
            bin: win32.join(home, ".local", "bin", "claude.exe"),
            env: {
                USERPROFILE: home,
                APPDATA: env.APPDATA,
                LOCALAPPDATA: env.LOCALAPPDATA,
                SystemRoot: env.SystemRoot,
                PATH: `${env.SystemRoot}\\System32`,
                TEMP: tmp,
                TMP: tmp
            }
        };
    }
    return { bin: posix.join(home, ".local", "bin", "claude"), env: { HOME: home, USER: env.USER, PATH: "/usr/bin:/bin", TMPDIR: tmp } };
}

const MODEL_RE = /^claude-[a-z0-9-]+$/;
const TIMEOUT_MS = 120_000;

/** Why there is no answer, shown in the plugins' toast. */
const TEXT = {
    invalid: "Parámetros no válidos",
    empty: "Respuesta vacía"
} as const;

export interface ClaudeResult {
    ok: boolean;
    text: string;
}

// No tools, MCP, CLAUDE.md, skills, hooks, memory, language setting or saved session; runs in a throwaway empty dir.
const ISOLATION_ARGS = [
    "-p", "--safe-mode", "--settings", '{"language":""}', "--tools", "", "--strict-mcp-config",
    "--no-session-persistence", "--effort", "low"
];

export async function runClaude(_: IpcMainInvokeEvent, systemPrompt: string, input: string, model: string): Promise<ClaudeResult> {
    if (typeof systemPrompt !== "string" || typeof input !== "string" || !MODEL_RE.test(model))
        return { ok: false, text: TEXT.invalid };

    const cwd = await mkdtemp(join(tmpdir(), "discord-claude-"));
    try {
        const claude = claudeProcess(process.platform, process.env, homedir(), tmpdir());
        const text = await new Promise<string>((resolve, reject) => {
            const child = execFile(
                claude.bin,
                [...ISOLATION_ARGS, "--model", model, "--system-prompt", systemPrompt],
                {
                    cwd,
                    timeout: TIMEOUT_MS,
                    maxBuffer: 1 << 20,
                    env: { ...claude.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }
                },
                (err, stdout, stderr) => err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout.trim())
            );
            // execFile always pipes stdin; without it claude would wait for input until the timeout.
            if (!child.stdin) {
                child.kill();
                return reject(new Error("claude was started without a stdin pipe"));
            }
            child.stdin.end(input);
        });
        return text ? { ok: true, text } : { ok: false, text: TEXT.empty };
    } catch (e) {
        // Everything rejected above is an Error: execFile's, or the missing pipe's.
        return { ok: false, text: (e as Error).message };
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
}
