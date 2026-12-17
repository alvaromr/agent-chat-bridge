// What Discord's launcher starts: the classic app, the one the patch works in, or Phoenix, Discord's new one. Its
// settings, launcher_settings.toml in the folder that holds the app-<version> ones, say so in a line before any table,
// `distribution = "phoenix"`; `"app"`, or no line, is the classic app. Discord's own switch writes the same line. Only
// erasable TypeScript, so scripts/ (the modules of scripts/os/) loads it with plain Node, as mod/ does inside Discord.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const settingsFile = (folder: string) => join(folder, "launcher_settings.toml");
/** The line's value, `phoenix`, with what is before and after it. */
const PHOENIX_LINE = /^(\s*distribution\s*=\s*)"phoenix"/;

/** The settings' lines, and which one starts Phoenix, or -1; null without settings. */
function phoenixLine(folder: string) {
    if (!existsSync(settingsFile(folder))) return null;
    const lines = readFileSync(settingsFile(folder), "utf8").split("\n");
    const table = lines.findIndex(line => line.trimStart().startsWith("["));
    const index = lines.findIndex(line => PHOENIX_LINE.test(line));
    return { lines, index: table >= 0 && index > table ? -1 : index };
}

/** Whether Discord's launcher in `folder` starts Phoenix. */
export const startsPhoenix = (folder: string) => (phoenixLine(folder)?.index ?? -1) >= 0;

/** Has a launcher set to start Phoenix start the classic app, leaving the rest of its settings; whether it was. */
export function startClassic(folder: string) {
    const found = phoenixLine(folder);
    if (!found || found.index < 0) return false;
    const text = found.lines.map((line, i) => i === found.index ? line.replace(PHOENIX_LINE, '$1"app"') : line).join("\n");
    // Renamed into place, as Discord does, so the launcher never reads half a file.
    const temporary = `${settingsFile(folder)}.${process.pid}.tmp`;
    try {
        writeFileSync(temporary, text);
        renameSync(temporary, settingsFile(folder));
    } finally {
        rmSync(temporary, { force: true });
    }
    return true;
}
