// Local socket for scripts/agent-chat-bridge.mjs. Only the user's account can connect: socket 0600 in a 0700 dir, or
// on Windows a named pipe (mod/src/platform.mts).
// Validates each request, reads files to attach, hands the request to the renderer and brings Discord to the front
// after a draft.
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { chmodSync, mkdirSync, rmSync } from "fs";
import { connect, createServer, Socket } from "net";
import { userInfo } from "os";
import { dirname } from "path";

import { readAttachments } from "./attachments";
import { type ComposeEvent, type ComposeRequest, type ComposeResult, IPC } from "./ipc";
import { APP_NAME } from "./name.mts";
import { isPipe, socketPath } from "./platform.mts";
import { log } from "./plugin-api/log";
import { isValid, watchRequest } from "./validate";

const SOCKET = socketPath(process.platform, app.getPath("appData"), userInfo().username);
const ON_DISK = !isPipe(process.platform);
const MAX_REQUEST_BYTES = 16 * 1024;
const TIMEOUT_MS = 10_000;
/** How often a socket held by another Discord is tried again. */
const RETRY_MS = 2_000;

/** Why a request couldn't be done, as the CLI shows it to the user, and why the CLI can't reach this Discord. */
const TEXT = {
    invalid: "Petición no válida",
    noWindow: "Discord no tiene la ventana principal abierta",
    noAnswer: "Discord no respondió",
    failed: "Discord no pudo atender la petición",
    cannotListen: (reason: string) =>
        `El CLI agent-chat-bridge no podrá usar este Discord: no se pudo abrir su canal local (${reason}). Sal de Discord del todo y vuelve a abrirlo.`
} as const;

const pending = new Map<number, (result: ComposeResult) => void>();
let nextId = 0;

ipcMain.on(IPC.composeResponse, (_, id: number, result: ComposeResult) => pending.get(id)?.(result));

const mainWindow = () => BrowserWindow.getAllWindows().find(w => {
    const url = w.webContents.getURL();
    return url.startsWith("https://discord.com/") && !url.startsWith("https://discord.com/popout");
});

/** Open `watch` connections and their chats. The renderer only forwards messages of chats someone watches. */
const watchers = new Map<Socket, Set<string>>();
const watchedChats = () => [...new Set([...watchers.values()].flatMap(ids => [...ids]))];
const announceWatched = () => mainWindow()?.webContents.send(IPC.watchSet, watchedChats());

ipcMain.on(IPC.watchGet, e => {
    e.returnValue = watchedChats();
});
ipcMain.on(IPC.watchEvent, (_, event: ComposeEvent) => {
    for (const [conn, ids] of watchers) if (ids.has(event?.chat?.id)) conn.write(JSON.stringify(event) + "\n");
});

function startWatching(conn: Socket, ids: string[]) {
    watchers.set(conn, new Set(ids));
    announceWatched();
    conn.on("close", () => {
        watchers.delete(conn);
        announceWatched();
    });
    conn.write(JSON.stringify({ ok: true, escuchando: ids }) + "\n");
}

async function handle(raw: string): Promise<ComposeResult> {
    let req: unknown;
    try {
        req = JSON.parse(raw);
    } catch {
        // Not JSON: it stays undefined, which isValid() refuses.
    }
    if (!isValid(req)) return { ok: false, error: TEXT.invalid };

    const win = mainWindow();
    if (!win) return { ok: false, error: TEXT.noWindow };

    if (req.attach?.length) {
        const files = readAttachments(req.attach);
        if (typeof files === "string") return { ok: false, error: files };
        req = { ...req, attach: undefined, files };
    }

    // Stryker disable next-line UpdateOperator: counting down gives unique ids too.
    const id = nextId++;
    const answered = new Promise<ComposeResult>(resolve => {
        const timer = setTimeout(() => resolve({ ok: false, error: TEXT.noAnswer }), TIMEOUT_MS);
        pending.set(id, r => {
            clearTimeout(timer);
            resolve(r);
        });
        win.webContents.send(IPC.composeRequest, id, req);
    });
    // Stryker disable next-line ArrowFunction: it only frees the entry; a late answer to an answered request changes nothing.
    const result = await answered.finally(() => pending.delete(id));

    // Only a loaded draft brings Discord to the front; listing and reading stay in the background.
    if (result.ok && "borradorCargado" in result && !(req as ComposeRequest).dryRun && !(req as ComposeRequest).background) {
        if (win.isMinimized()) win.restore();
        win.show();
        app.focus({ steal: true });
    }
    return result;
}

/**
 * Listens on the CLI's socket while Discord runs, without letting a failure escape as an exception: Electron would show
 * it to the user as a crash of Discord's main process. A socket in use is waited for, as another Discord holds it: a
 * second instance runs this before Discord quits it (only the first instance stays), and a restart can start before
 * the previous process has let it go. On disk, a socket that nothing answers on was left by a run that didn't exit
 * cleanly, and is replaced. Any other failure is told to the user, as the CLI can't reach this Discord.
 */
export function startComposeServer() {
    let quitting = false;
    let waiting: NodeJS.Timeout | undefined;
    let waited = false;

    const server = createServer(conn => {
        let data = "";
        conn.setEncoding("utf8");
        conn.on("data", chunk => {
            data += chunk;
            if (data.length > MAX_REQUEST_BYTES) return conn.destroy();
            if (!data.includes("\n") || watchers.has(conn)) return;
            const line = data.slice(0, data.indexOf("\n"));
            const ids = watchRequest(line);
            if (ids) return startWatching(conn, ids);
            // Every request gets an answer, so a failure never leaves the CLI waiting for one.
            handle(line)
                .catch((err: unknown): ComposeResult => {
                    log.error(`CLI request failed: ${err instanceof Error ? err.message : err}`);
                    return { ok: false, error: TEXT.failed };
                })
                .then(r => conn.end(JSON.stringify(r) + "\n"));
        });
        // Without a listener a socket error would crash the main process. The CLI hanging up (Ctrl+C on watch, a closed
        // pipe) is normal; anything else is logged, by code only.
        conn.on("error", (err: NodeJS.ErrnoException) => {
            if (err.code !== "EPIPE" && err.code !== "ECONNRESET") log.error(`CLI connection failed: ${err.code ?? err.message}`);
        });
    });

    const listen = () => {
        if (!quitting) server.listen(SOCKET);
    };
    const fail = (err: unknown) => {
        const reason = (err as NodeJS.ErrnoException).code ?? String(err);
        log.error(`CLI socket unavailable: ${reason}`);
        if (server.listening) server.close();
        void dialog.showMessageBox({ type: "warning", message: APP_NAME, detail: TEXT.cannotListen(reason) });
    };
    const waitForIt = () => {
        if (!waited) log.info(`CLI socket held by another Discord; trying again every ${RETRY_MS / 1000} s`);
        waited = true;
        waiting = setTimeout(listen, RETRY_MS);
        waiting.unref();
    };

    server.on("listening", () => {
        try {
            if (ON_DISK) chmodSync(SOCKET, 0o600);
        } catch (err) {
            return fail(err);
        }
        if (waited) log.info("CLI socket listening");
    });
    server.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EADDRINUSE") return fail(err);
        const probe = connect(SOCKET);
        probe.on("connect", () => {
            probe.destroy();
            waitForIt();
        });
        probe.on("error", () => {
            if (!ON_DISK) return waitForIt();
            try {
                rmSync(SOCKET, { force: true });
            } catch (rmErr) {
                return fail(rmErr);
            }
            listen();
        });
    });
    app.on("will-quit", () => {
        quitting = true;
        clearTimeout(waiting);
        // Only the instance listening owns the socket; another instance's stays.
        if (!server.listening) return;
        server.close();
        if (ON_DISK) rmSync(SOCKET, { force: true });
    });

    try {
        if (ON_DISK) mkdirSync(dirname(SOCKET), { recursive: true, mode: 0o700 });
    } catch (err) {
        return fail(err);
    }
    listen();
}
