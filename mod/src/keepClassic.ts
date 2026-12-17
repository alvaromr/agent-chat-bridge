// Keeps the classic Discord opening where its servers chose Phoenix, its new app, for the user's account, once the user
// said yes (docs/decisions/keep-classic-discord.md). Discord's page asks the main process to write that choice into the
// settings of Discord's launcher as soon as it connects, and every hour; here the request is turned down, and on
// quitting the settings are put right if anything else of Discord's wrote them. mod/src/renderer/keepClassic.ts keeps
// the page from asking.
import type { app, ipcMain } from "electron";
import { basename, dirname } from "path";

import { readClassicChoice, writeClassicChoice } from "./classicChoice.mts";
import { startClassic } from "./launcherSettings.mts";
import { log } from "./plugin-api/log";

/** Discord's IPC channel on which its servers' choice gets written. */
const SELECT = "DISCORD_APP_SELECT_LAUNCHER_DISTRIBUTION";
/** The one of Discord's own switch button, which starts Phoenix at once. */
const SWITCH = "DISCORD_APP_BEGIN_DISTRIBUTION_SWITCH";

type Handler = Parameters<typeof ipcMain.handle>[1];

/** Whether the user said yes to keeping the classic Discord. */
export const keepsClassic = (choiceFile: string) => readClassicChoice(choiceFile) === "yes";

/**
 * The folder of Discord's launcher settings: the one that holds the app-<version> folder `path` is in, or null for a
 * Discord without launcher, which is in no such folder.
 */
export function launcherFolder(path: string): string | null {
    const parent = dirname(path);
    if (parent === path) return null;
    return /^app-\d/.test(basename(path)) ? parent : launcherFolder(parent);
}

/**
 * Wraps Discord's two handlers as it registers them, so it has to run before Discord's code. `choiceFile` has the
 * user's answer (classicChoice.mts), read on each request, so a change applies at once.
 */
export function guardLauncherChoice(ipc: Pick<typeof ipcMain, "handle">, choiceFile: string) {
    const register = ipc.handle.bind(ipc);

    /** Turns Phoenix down as Discord's own handler does where it can't be chosen, so the page doesn't offer it either. */
    const select = (handler: Handler): Handler => (event, distribution, ...rest) => {
        if (distribution !== "phoenix" || !keepsClassic(choiceFile)) return handler(event, distribution, ...rest);
        log.info("Discord asked for its launcher to start Phoenix: ignored, as the user keeps the classic app");
        return "unavailable";
    };

    /** The user's own switch is the newer word: what they said before no longer holds. */
    const begin = (handler: Handler): Handler => async (...args) => {
        const result = await handler(...args);
        if (result === "started") writeClassicChoice(choiceFile, "no");
        return result;
    };

    ipc.handle = (channel, handler) => {
        if (channel === SELECT) register(channel, select(handler));
        else if (channel === SWITCH) register(channel, begin(handler));
        else register(channel, handler);
    };
}

/** On quitting, has the launcher in `folder` start the classic app next time, whatever wrote its settings meanwhile. */
export function keepClassicOnQuit(electronApp: Pick<typeof app, "on">, folder: string | null, choiceFile: string) {
    if (!folder) return;
    electronApp.on("will-quit", () => {
        try {
            if (keepsClassic(choiceFile) && startClassic(folder)) log.info("Discord's launcher was set to start Phoenix: it starts the classic app again");
        } catch (err) {
            // Thrown here, Electron would show the user its error dialog as Discord closes; the scheduled check tries again.
            log.error("Discord's launcher may start Phoenix: its settings couldn't be put right", err);
        }
    });
}
