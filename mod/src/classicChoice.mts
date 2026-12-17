// The user's answer to whether agent-chat-bridge keeps the classic Discord where Discord chose Phoenix, its new app, for
// their account (docs/decisions/keep-classic-discord.md). A file of its own in the app's folder: scripts/ asks and
// writes it, and mod/ obeys it inside Discord. Only erasable TypeScript, so the scripts load it with plain Node.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** `yes` keeps the classic Discord; `no` leaves Discord's choice, and the scheduled check doesn't ask again. */
export type ClassicChoice = "yes" | "no";

/** Where the answer is, in agent-chat-bridge's folder. */
export const classicChoiceFile = (folder: string) => join(folder, "keep-classic");

/** The answer, or null before there is one. A file with anything else counts as none, so the user is asked. */
export function readClassicChoice(file: string): ClassicChoice | null {
    let saved: string;
    try {
        saved = readFileSync(file, "utf8").trim();
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
    }
    return saved === "yes" || saved === "no" ? saved : null;
}

export function writeClassicChoice(file: string, choice: ClassicChoice) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, choice);
}
