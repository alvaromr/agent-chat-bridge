// What the systems share: Discord installs itself into the user's folder, one app-<version> folder per update, and
// starts the newest. Seen on Linux (Discord 1.0.169, ~/.config/discord/app-1.0.169/resources) and on macOS since
// 0.0.424 (scripts/os/darwin.mjs); on Windows, as its installer has always done.
// Beside them, the launcher may start Phoenix, Discord's new app, from a phoenix-<version> folder: a native program
// without app.asar, which the patch can't load into (AGENTS.md, «When Discord updates»); which one it starts is in its
// settings (mod/src/launcherSettings.mts).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { newest, versionOf } from "../versions.mjs";

/** The names of the app folders in `discord`. */
export const appFolders = (/** @type {string} */ discord) => readdirSync(discord).filter(name => versionOf(name, "app-"));

/** The newest app folder in `discord`, or null when there is none. */
export function newestApp(discord) {
    if (!existsSync(discord)) return null;
    const app = newest(readdirSync(discord), "app-");
    return app && join(discord, app);
}

/** Its resources, where Windows and Linux keep them. */
export function newestResources(discord) {
    const app = newestApp(discord);
    return app && join(app, "resources");
}
