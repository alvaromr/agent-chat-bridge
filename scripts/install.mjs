// The CLI's own commands, besides its requests to Discord (scripts/agent-chat-bridge.mjs). In the release's executable,
// `install` sets everything up and `uninstall` takes it down; `inject`, `uninject`, `check-discord` and `repatch` are
// the steps a clone runs with pnpm, which the scheduled re-patch calls the executable for. Each command's module loads
// only when it runs.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { classicChoiceFile } from "../mod/src/classicChoice.mts";
import { INSTALLED, STATE, unpack, UNPACKED, UV, VERSION } from "./bundle.mjs";

/** Where Claude Code finds the skill. */
const SKILL = join(homedir(), ".claude", "skills", "agent-chat-bridge");
/** Dictation's worker, unpacked, and the model `install --dictation` downloads, Dictation's default. */
const WORKER = join(STATE, "dictation", "worker");
const MODEL = "mlx-community/whisper-large-v3-turbo";
/** How long Claude Code gets to say whether it is logged in. */
const CLAUDE_WAIT_MS = 60_000;

/** What the person installing reads. */
const TEXT = {
    fromClone: "En un clon del repo no se usa install ni uninstall: Discord se parchea con pnpm inject, la comprobación "
        + "con pnpm repatch install, y la skill y el comando con pnpm links (AGENTS.md, «Commands»).",
    usage: "Uso: agent-chat-bridge install [--dictation]",
    noDictation: "Este ejecutable no trae el dictado: solo lo trae el de Mac con Apple Silicon. Instala sin --dictation.",
    model: `Dictado: descargando el modelo ${MODEL} (unos 1,6 GB) en la caché de Hugging Face.`,
    modelFailed: `Dictado: no se ha podido descargar el modelo ${MODEL}. Repite agent-chat-bridge install --dictation.`,
    noClaude: (/** @type {string} */ bin, /** @type {string} */ how) => `Falta Claude Code en ${bin}: lo necesitan el `
        + `Corrector, Autorespuesta y la skill. Instálalo con su instalador nativo (${how}), abre claude, entra con /login `
        + "y repite agent-chat-bridge install.",
    loggedOut: (/** @type {string} */ bin, /** @type {string} */ said) => `Claude Code (${bin}) no tiene sesión iniciada`
        + `${said ? ` (claude auth status: ${said})` : ""}. Abre claude, entra con /login y repite agent-chat-bridge install.`,
    claudeSilent: (/** @type {string} */ bin) => `Claude Code (${bin}) no ha respondido en un minuto a claude auth status, así `
        + "que no sé si tiene sesión iniciada. Abre claude, comprueba que responde y repite agent-chat-bridge install.",
    installed: `agent-chat-bridge ${VERSION} instalado. La skill de Claude Code está en ${SKILL}. Abre Discord para usarlo.`,
    uninstalled: binary => `agent-chat-bridge desinstalado; tus ajustes siguen en ${STATE}. Para terminar, borra ${binary}.`
};

/** Whether this runs as the executable; a clone says how it installs instead. */
function fromExecutable() {
    if (INSTALLED) return true;
    console.error(TEXT.fromClone);
    process.exitCode = 2;
    return false;
}

const inject = async (/** @type {string} */ command) => (await import("./inject.mjs")).patch(command);
const repatch = async (/** @type {string | undefined} */ command) => (await import("./repatch.mjs")).main(command);
/** Whether macOS's helper app did the step well, or null where this process has to do it. */
const handOver = async (/** @type {"access" | "check-discord" | "uninstall"} */ step) => (await import("./hand-over.mjs")).handOver(step);

/**
 * Dictation's engine, with the uv the executable carries, and its model. Where the worker can't run, it installs
 * nothing and says why, as setup-dictation.mjs does. Returns whether the install can go on.
 */
async function installDictation() {
    if (!existsSync(UV)) {
        console.error(TEXT.noDictation);
        process.exitCode = 2;
        return false;
    }
    const status = (await import("./setup-dictation.mjs")).setUpDictation(UV, WORKER, false);
    if (status) {
        process.exitCode = status;
        return false;
    }
    const hf = join(WORKER, ".venv", "bin", "hf");
    if (!existsSync(hf)) return true;
    console.log(TEXT.model);
    const download = spawnSync(hf, ["download", MODEL], { stdio: "inherit" });
    if (download.status === 0) return true;
    console.error(TEXT.modelFailed);
    process.exitCode = download.status ?? 1;
    return false;
}

/**
 * Whether Claude Code is where the plugins run it and logged in, asked with the environment they give it; if not, the
 * user reads how to fix it, since the plugins would only fail once used.
 */
async function claudeReady() {
    const { claudeProcess } = await import("../plugins/shared/run.ts");
    const { system } = await import("./os/index.mjs");
    const claude = claudeProcess(process.platform, process.env, homedir(), tmpdir());
    if (!existsSync(claude.bin)) {
        console.error(TEXT.noClaude(claude.bin, system.claudeInstall));
        process.exitCode = 1;
        return false;
    }
    const status = spawnSync(claude.bin, ["auth", "status", "--json"], { env: claude.env, encoding: "utf8", timeout: CLAUDE_WAIT_MS });
    if (status.status === 0 && /"loggedIn":\s*true/.test(status.stdout)) return true;
    const silent = /** @type {NodeJS.ErrnoException | undefined} */ (status.error)?.code === "ETIMEDOUT";
    console.error(silent
        ? TEXT.claudeSilent(claude.bin)
        : TEXT.loggedOut(claude.bin, (status.stderr ?? "").trim() || (status.error?.message ?? "")));
    process.exitCode = 1;
    return false;
}

/**
 * Whether Discord's folder can be read, by macOS's helper app where this process can't; if not, the user reads why
 * before anything else: an install would stop halfway, an uninstall would leave Discord patched without the patch's
 * files, and so unable to start, and a check would end in a stack trace.
 */
async function discordReadable() {
    const handed = await handOver("access");
    if (handed !== null) return handed;
    const blocked = (await import("./discord-app.mjs")).accessBlocked();
    if (!blocked) return true;
    console.error(blocked);
    process.exitCode = 1;
    return false;
}

/**
 * The files, the skill, with `--dictation` Dictation's engine and model, the patch and the scheduled check. Discord
 * must be closed for the patch; Dictation's download comes first, so it can be open meanwhile.
 */
async function install(/** @type {string[]} */ options) {
    if (!fromExecutable()) return;
    if (options.some(option => option !== "--dictation")) {
        console.error(TEXT.usage);
        process.exitCode = 2;
        return;
    }
    if (!await claudeReady() || !await discordReadable()) return;
    unpack();
    rmSync(SKILL, { recursive: true, force: true });
    cpSync(join(STATE, "skills", "agent-chat-bridge"), SKILL, { recursive: true });
    if (options.includes("--dictation") && !await installDictation()) return;
    await inject("install");
    // Without the check the rest works, and repatch has said what is missing.
    if (!await repatch("install")) return;
    console.log(TEXT.installed);
}

/**
 * The patch, the scheduled check, the skill and the files go; the settings stay, and so does the executable. The patch
 * goes first: one that can't be removed ends it there, with macOS's helper app and its permissions still in place.
 */
async function uninstall() {
    if (!fromExecutable() || await handOver("uninstall") !== null || !await discordReadable()) return;
    if (existsSync((await import("./discord-app.mjs")).original())) await inject("uninstall");
    await repatch("uninstall");
    rmSync(SKILL, { recursive: true, force: true });
    for (const dir of UNPACKED) rmSync(join(STATE, dir), { recursive: true, force: true });
    // The yes to keeping the classic Discord was for the plugins: a later install asks again.
    rmSync(classicChoiceFile(STATE), { force: true });
    console.log(TEXT.uninstalled(process.execPath));
}

/** The CLI's own commands: what each does, as its help lists it, and what runs it with the arguments after its name. */
export const LOCAL_COMMANDS = {
    install: {
        summary: "instala el parche de Discord, la skill de Claude Code y la comprobación tras cada actualización (con Discord cerrado); "
            + "con --dictation, en un Mac con Apple Silicon, también el dictado (unos 2,2 GB)",
        run: install
    },
    uninstall: { summary: "quita todo eso, el dictado incluido; tus ajustes y el modelo se quedan", run: uninstall },
    inject: { summary: "vuelve a parchear Discord (con Discord cerrado)", run: () => inject("install") },
    uninject: { summary: "quita el parche de Discord", run: () => inject("uninstall") },
    "check-discord": {
        summary: "comprueba que el parche encaja con el código del Discord que se abrió por última vez",
        run: async () => {
            if (await handOver("check-discord") !== null || !await discordReadable()) return;
            await import("./check-discord/code.mjs");
            await import("./check-discord/css.mjs");
        }
    },
    "keep-classic": {
        summary: "on o off: si Discord elige para tu cuenta Phoenix, su app nueva, donde los plugins no funcionan, mantener el Discord "
            + "clásico o no; sin nada, dice qué elegiste",
        run: async (/** @type {string[]} */ [word]) => (await import("./keep-classic.mjs")).command(word)
    },
    repatch: { summary: "la comprobación programada: install, uninstall, run o apply", run: (/** @type {string[]} */ [command]) => repatch(command) }
};
