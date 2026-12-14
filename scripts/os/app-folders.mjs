// What the systems share: Discord installs itself into the user's folder, one app-<version> folder per update, and
// starts the newest. Seen on Linux (Discord 1.0.169, ~/.config/discord/app-1.0.169/resources) and on macOS since
// 0.0.424 (scripts/os/darwin.mjs); on Windows, as its installer has always done.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** An app folder's version as numbers, or null for any other folder. */
const appVersion = name => name.match(/^app-(\d+)\.(\d+)\.(\d+)$/)?.slice(1).map(Number) ?? null;
const newer = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The newest app folder in `discord`, or null when there is none. */
export function newestApp(discord) {
    if (!existsSync(discord)) return null;
    const apps = readdirSync(discord).filter(name => appVersion(name));
    const newest = apps.sort((a, b) => newer(/** @type {number[]} */ (appVersion(b)), /** @type {number[]} */ (appVersion(a))))[0];
    return newest ? join(discord, newest) : null;
}

/** Its resources, where Windows and Linux keep them. */
export function newestResources(discord) {
    const app = newestApp(discord);
    return app && join(app, "resources");
}
