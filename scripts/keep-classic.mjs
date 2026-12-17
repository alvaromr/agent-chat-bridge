// Keeps the classic Discord, the one the patch works in, where Discord's launcher was set to start Phoenix, its new app:
// Discord's servers choose it per account (docs/decisions/keep-classic-discord.md). The user is asked once, and the
// answer lives in agent-chat-bridge's folder (mod/src/classicChoice.mts), where mod/ obeys it inside Discord. Shared by
// the patcher (scripts/inject.mjs) and the scheduled check (scripts/repatch.mjs); `keep-classic` is also a command
// (scripts/install.mjs).
import { classicChoiceFile, readClassicChoice, writeClassicChoice } from "../mod/src/classicChoice.mts";
import { INSTALLED, STATE } from "./bundle.mjs";
import { system } from "./os/index.mjs";

const FILE = classicChoiceFile(STATE);
const INJECT = INSTALLED ? "agent-chat-bridge inject" : "pnpm inject";

/** What the user reads. */
const TEXT = {
    question: "Discord ha elegido para tu cuenta Phoenix, su app nueva, y los plugins de agent-chat-bridge no funcionan en ella. "
        + "¿Mantengo el Discord clásico, con los plugins? Haré que Discord se abra siempre en el clásico, aunque Discord vuelva a elegir "
        + "Phoenix para tu cuenta. Si Discord está abierto, habrá que cerrarlo, y si estás en una llamada, se cortará. Podrás "
        + "cambiarlo con agent-chat-bridge keep-classic off, o con el botón del propio Discord para pasar a Phoenix.",
    keep: "Mantener el clásico",
    leave: "Dejar Phoenix",
    usage: "Uso: agent-chat-bridge keep-classic [on|off]",
    yes: `agent-chat-bridge mantiene el Discord clásico. Si Discord se abre en Phoenix, ciérralo y ejecuta ${INJECT}, o espera a la `
        + "próxima comprobación programada.",
    no: "agent-chat-bridge deja que Discord elija qué app se abre, la clásica o Phoenix, y no te lo volverá a preguntar. Para "
        + "mantener la clásica: agent-chat-bridge keep-classic on.",
    unset: "Aún no has elegido: si Discord elige Phoenix para tu cuenta, agent-chat-bridge te preguntará si mantiene el clásico."
};

const save = (/** @type {import("../mod/src/classicChoice.mts").ClassicChoice} */ choice) => writeClassicChoice(FILE, choice);
const choice = () => readClassicChoice(FILE);

/**
 * Has Discord's launcher start the classic app if it was set to start Phoenix and the user wants that, asking those who
 * haven't said. Someone who said no is asked `again` only when they run a command that needs the classic one. What
 * happened: `classic`, the launcher starts it already; `kept`, set back as the user said before; `accepted`, as they say
 * now; or `declined`, with the `reason` when the question was asked now. Discord's folder has to be readable.
 * @param {{ again: boolean }} options
 * @returns {{ result: "classic" | "kept" | "accepted" | "declined", reason?: string }}
 */
export function keepClassic({ again }) {
    if (!system.startsPhoenix()) return { result: "classic" };
    const before = choice();
    if (before === "no" && !again) return { result: "declined" };
    if (before !== "yes") {
        const answer = system.ask(TEXT.question, TEXT.keep, TEXT.leave);
        save(answer.ok ? "yes" : "no");
        if (!answer.ok) return { result: "declined", reason: answer.reason };
    }
    system.startClassic();
    return { result: before === "yes" ? "kept" : "accepted" };
}

/**
 * Opens Discord, in the classic app for those who keep it: an unpatched one, as each new version is at first, obeys
 * Discord's servers and may have set the launcher to start Phoenix.
 */
export function openDiscord() {
    if (choice() === "yes" && system.startsPhoenix()) system.startClassic();
    system.open();
}

/** The `keep-classic` command: says what the user chose, or changes it. It touches no file of Discord's. */
export function command(/** @type {string | undefined} */ word) {
    if (word === "on") save("yes");
    else if (word === "off") save("no");
    else if (word !== undefined) {
        console.error(TEXT.usage);
        process.exitCode = 2;
        return;
    }
    console.log(TEXT[choice() ?? "unset"]);
}
