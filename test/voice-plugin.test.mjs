// @vitest-environment happy-dom
// The Nota de voz plugin (plugins/voice/index.tsx) on a fake Discord, with the recorder and the sender faked: its chat
// box button, recording and stopping, the preview the user confirms or discards, Escape, leaving the chat, the length
// limit, and every way a recording ends. Run with `pnpm test`.
import "./fake-native.mjs";

import assert from "node:assert/strict";

import { afterEach, beforeAll, beforeEach, test, vi } from "vitest";

import { $, keydown, mouse, render } from "./dom.mjs";
import { channel, FluxDispatcher, openModal, reset, showToast, state } from "./fake-discord.mjs";

vi.mock("../mod/src/plugin-api/discord.ts", () => import("./fake-discord.mjs"));

/** The microphone: each recording made, and how the next one opens and stops. @type {any} */
const mic = vi.hoisted(() => ({ recordings: [], next: null }));
vi.mock("../plugins/voice/capture.ts", () => ({
    startRecording: async (onError, process) => {
        const how = mic.next ?? {};
        mic.next = null;
        await how.wait;
        if (how.fail) throw how.fail;
        const rec = {
            onError,
            process,
            stopped: 0,
            cancelled: 0,
            result: how.result ?? { ogg: new Uint8Array([1, 2, 3]), durationSecs: 65, waveform: "AQID" },
            stop: () => (rec.stopped++, how.stopWait ? how.stopWait.then(() => how.stopError ? Promise.reject(how.stopError) : rec.result) : how.stopError ? Promise.reject(how.stopError) : Promise.resolve(rec.result)),
            cancel: () => void rec.cancelled++
        };
        mic.recordings.push(rec);
        return rec;
    }
}));

/** The sender: every message sent, and whether the next send fails or blocks. @type {any} */
const sender = vi.hoisted(() => ({ calls: [], fail: null, block: null }));
vi.mock("../plugins/voice/send.ts", () => ({
    sendVoiceMessage: async (ch, voice) => {
        sender.calls.push({ channelId: ch.id, voice });
        if (sender.block) await sender.block.promise;
        if (sender.fail) throw sender.fail;
    }
}));

const React = await import("react");
const { act } = React;
const { savedSettings } = await import("../mod/src/renderer/settings.ts");
const { default: voice } = await import("../plugins/voice/index.tsx");

const toasts = () => showToast.mock.calls.map(([toast]) => toast);
/** Lets every pending microtask settle and React apply its updates. */
const settle = () => act(async () => {
    await Promise.resolve();
    await Promise.resolve();
});
/** @returns {any} */
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => (resolve = res, reject = rej));
    return { promise, resolve, reject };
};
/** The blob URL the preview frees when it closes. @type {any} */
let revoke;
/** Discord's action when the user opens a chat. */
const channelSelect = channelId => FluxDispatcher.dispatch({ type: "CHANNEL_SELECT", channelId });

beforeAll(() => {
    voice.settings.pluginName = voice.name;
    voice.start?.();
});
beforeEach(async () => {
    keydown(document.body, "Escape");
    await settle();
    reset();
    for (const key of Object.keys(savedSettings)) delete savedSettings[key];
    mic.recordings.length = 0;
    mic.next = null;
    sender.calls.length = 0;
    sender.fail = null;
    sender.block = null;
    URL.createObjectURL = vi.fn(() => "blob:voice");
    URL.revokeObjectURL = revoke = vi.fn();
    state.selected = "1";
    state.channels.set("1", channel({ id: "1", name: "chat" }));
    state.channels.set("2", channel({ id: "2", name: "other" }));
});
afterEach(() => void vi.useRealTimers());

/** The chat box button, as Discord renders it in the main chat of `id`. */
function button(isMainChat = true, id = "1") {
    render(React.createElement(/** @type {any} */ (voice.chatBarButton.render), { isMainChat, channel: { id } }));
    return $("[role=button]");
}
const label = () => $("[role=button]")?.getAttribute("aria-label");
const iconClass = () => $("[role=button] svg")?.getAttribute("class");
const primary = () => $('[data-variant="primary"]');
const secondary = () => $('[data-variant="secondary"]');
/** Clicks the button to start recording, and again to stop and open the preview. */
async function record() {
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
}

test("voice: no button outside the main chat box", () => {
    button(false);
    assert.equal($("[role=button]"), null);
});

test("voice: records, previews with a playable note, and sends it on «Enviar»", async () => {
    button();
    assert.equal(label(), "Nota de voz");
    mouse($("[role=button]"));
    await settle();
    assert.equal(label(), "Grabando (hasta 10 min): pulsa para parar (Escape cancela)");
    assert.equal(iconClass(), "dm-voice-recording");
    assert.equal(mic.recordings.length, 1);
    assert.equal(mic.recordings[0].process, true, "noise reduction on by default");

    mouse($("[role=button]"));
    await settle();
    assert.equal(mic.recordings[0].stopped, 1);
    assert.equal(label(), "Nota de voz", "back to idle once the preview is up");
    assert.ok($("[role=dialog]"), "the preview opened");
    assert.equal($("[role=dialog] p").textContent, "Duración 1:05. Escúchala y envíala, o descártala.");
    assert.equal($("[role=dialog] audio").getAttribute("src"), "blob:voice");
    assert.equal(primary().textContent, "Enviar");
    assert.equal(secondary().textContent, "Descartar");

    mouse(primary());
    await settle();
    assert.equal(sender.calls.length, 1);
    assert.equal(sender.calls[0].channelId, "1");
    assert.equal(sender.calls[0].voice.waveform, "AQID");
    assert.deepEqual(toasts(), [{ text: "Enviando la nota de voz…" }, { text: "Nota de voz enviada", variant: "success" }]);
    assert.equal($("[role=dialog]"), null, "the preview closed");
    assert.equal(revoke.mock.calls.length, 1, "the blob URL freed");
});

test("voice: the noise reduction setting off records raw", async () => {
    savedSettings["Nota de voz"] = { noiseReduction: false };
    button();
    mouse($("[role=button]"));
    await settle();
    assert.equal(mic.recordings[0].process, false);
});

test("voice: «Descartar» drops the note without sending", async () => {
    button();
    await record();
    mouse(secondary());
    await settle();
    assert.equal(sender.calls.length, 0);
    assert.equal($("[role=dialog]"), null);
    assert.equal(revoke.mock.calls.length, 1);
});

test("voice: a failed send keeps the preview open, with «Descartar» back, and warns", async () => {
    sender.fail = new Error("sin permiso");
    button();
    await record();
    mouse(primary());
    await settle();
    assert.equal(sender.calls.length, 1);
    assert.deepEqual(toasts().at(-1), { text: "No se pudo enviar la nota de voz: sin permiso", variant: "critical" });
    assert.ok($("[role=dialog]"), "the preview stays so the user can retry or discard");
    assert.equal(primary().textContent, "Enviar");
    mouse(secondary());
    await settle();
    assert.equal($("[role=dialog]"), null);
});

test("voice: while it sends, «Descartar» is gone and neither «Enviar» nor closing does anything", async () => {
    sender.block = deferred();
    button();
    await record();
    mouse(primary());
    await settle();
    assert.equal(primary().textContent, "Enviando…");
    assert.equal(secondary(), null, "nothing to discard once it is being sent");
    mouse(primary());
    mouse($("[data-close]"));
    await settle();
    assert.equal(sender.calls.length, 1, "the second click is ignored");
    assert.ok($("[role=dialog]"), "the preview stays open until the send ends");
    sender.block.resolve();
    await settle();
    assert.equal($("[role=dialog]"), null);
    assert.deepEqual(toasts().at(-1), { text: "Nota de voz enviada", variant: "success" });
});

test("voice: the preview's own close drops the note when it isn't sending", async () => {
    button();
    await record();
    mouse($("[data-close]"));
    await settle();
    assert.equal($("[role=dialog]"), null);
    assert.equal(sender.calls.length, 0);
});

test("voice: leaving the chat while recording discards the note and says so", async () => {
    button();
    mouse($("[role=button]"));
    await settle();
    await act(async () => channelSelect("1"));
    assert.equal(mic.recordings[0].cancelled, 0, "the same chat again keeps recording");
    await act(async () => channelSelect("2"));
    assert.equal(mic.recordings[0].cancelled, 1, "the microphone is freed");
    assert.equal(label(), "Nota de voz");
    assert.deepEqual(toasts().at(-1), { text: "Nota de voz descartada: has cambiado de chat." });
    // In the other chat there is nothing to stop: the button starts a new note there.
    document.body.innerHTML = "";
    button(true, "2");
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
    mouse(primary());
    await settle();
    assert.deepEqual(sender.calls.map(c => c.channelId), ["2"]);
});

test("voice: the chat is watched only while a recording is open", async () => {
    button();
    assert.equal(FluxDispatcher.subscribe.mock.calls.length, 0, "nothing watched before recording");
    await record();
    mouse(secondary());
    await settle();
    await act(async () => channelSelect("2"));
    assert.equal(toasts().length, 0, "a chat change once the recording ended says nothing");
    assert.deepEqual(FluxDispatcher.unsubscribe.mock.calls.map(([type]) => type), ["CHANNEL_SELECT"]);
});

test("voice: starting the plugin uses nothing of Discord, whose modules aren't loaded yet", () => {
    // A Discord piece looked up before its module loads throws; start() must not touch one.
    FluxDispatcher.subscribe.mockImplementationOnce(() => {
        throw new Error("[agent-chat-bridge] FluxDispatcher not found in Discord");
    });
    voice.start?.();
    assert.equal(FluxDispatcher.subscribe.mock.calls.length, 0);
});

test("voice: leaving the chat while the microphone opens frees it as soon as it arrives", async () => {
    const open = deferred();
    mic.next = { wait: open.promise };
    button();
    mouse($("[role=button]"));
    await settle();
    await act(async () => channelSelect(null));
    open.resolve();
    await settle();
    assert.equal(mic.recordings[0].cancelled, 1, "the microphone that arrives late is freed");
    assert.equal($("[role=dialog]"), null);
});

test("voice: at the length limit the recording stops by itself and the preview opens, nothing sent", async () => {
    vi.useFakeTimers();
    button();
    mouse($("[role=button]"));
    await settle();
    await act(async () => void vi.advanceTimersByTime(10 * 60_000 - 1));
    assert.equal(mic.recordings[0].stopped, 0);
    await act(async () => void vi.advanceTimersByTime(1));
    await settle();
    assert.equal(mic.recordings[0].stopped, 1);
    assert.deepEqual(toasts()[0], { text: "La nota de voz llegó a 10 minutos y se ha parado." });
    assert.ok($("[role=dialog]"), "the preview waits for «Enviar»");
    assert.equal(sender.calls.length, 0);
});

test("voice: stopping, cancelling or a failure before the limit leaves no stop pending", async () => {
    vi.useFakeTimers();
    button();
    await record();
    mouse(secondary());
    mouse($("[role=button]"));
    await settle();
    keydown(document.body, "Escape");
    await settle();
    mouse($("[role=button]"));
    await settle();
    await act(async () => mic.recordings[2].onError(new Error("desconectado")));
    await act(async () => void vi.advanceTimersByTime(10 * 60_000));
    await settle();
    assert.deepEqual(mic.recordings.map(r => r.stopped), [1, 0, 0], "no stop came later");
    assert.equal(toasts().some(t => t.text.startsWith("La nota de voz llegó")), false);
});

test("voice: Escape cancels while recording", async () => {
    button();
    mouse($("[role=button]"));
    await settle();
    keydown(document.body, "Escape");
    await settle();
    assert.equal(mic.recordings[0].cancelled, 1);
    assert.equal(label(), "Nota de voz");
    assert.equal($("[role=dialog]"), null);
});

test("voice: a failure while recording ends it and warns", async () => {
    button();
    mouse($("[role=button]"));
    await settle();
    await act(async () => mic.recordings[0].onError(new Error("desconectado")));
    assert.deepEqual(toasts().at(-1), { text: "Nota de voz: desconectado", variant: "critical" });
    assert.equal(label(), "Nota de voz");
    // A late error, once the recording is already gone, is ignored.
    const before = toasts().length;
    await act(async () => mic.recordings[0].onError(new Error("más tarde")));
    assert.equal(toasts().length, before, "nothing more to tell the user");
});

test("voice: the microphone not opening warns and leaves no recording", async () => {
    // A rejection that is not an Error (as getUserMedia can give) is shown as its text.
    mic.next = { fail: "NotAllowedError" };
    button();
    mouse($("[role=button]"));
    await settle();
    assert.deepEqual(toasts().at(-1), { text: "Nota de voz: no se pudo abrir el micrófono: NotAllowedError", variant: "critical" });
    assert.equal(label(), "Nota de voz");
    assert.equal(mic.recordings.length, 0);
});

test("voice: stopping before the microphone opened drops the recording that arrives", async () => {
    const open = deferred();
    mic.next = { wait: open.promise };
    button();
    mouse($("[role=button]"));
    await settle();
    assert.equal(iconClass(), "dm-voice-recording");
    // Stop while the microphone is still opening.
    mouse($("[role=button]"));
    await settle();
    assert.equal(label(), "Nota de voz");
    open.resolve();
    await settle();
    assert.equal(mic.recordings[0].cancelled, 1, "the recording is cancelled as soon as it opens");
    assert.equal($("[role=dialog]"), null);
});

test("voice: Escape while the microphone opens, then it fails, warns once", async () => {
    const open = deferred();
    mic.next = { wait: open.promise, fail: new Error("tarde") };
    button();
    mouse($("[role=button]"));
    await settle();
    keydown(document.body, "Escape");
    await settle();
    assert.equal(label(), "Nota de voz");
    open.resolve();
    await settle();
    assert.deepEqual(toasts().at(-1), { text: "Nota de voz: no se pudo abrir el micrófono: tarde", variant: "critical" });
});

test("voice: a chat deleted while encoding gets no preview", async () => {
    button();
    mouse($("[role=button]"));
    await settle();
    state.channels.delete("1");
    mouse($("[role=button]"));
    await settle();
    assert.equal($("[role=dialog]"), null);
    assert.equal(openModal.mock.calls.length, 0);
});

test("voice: Escape while encoding drops the finished note, with or without an error", async () => {
    // The stop resolves after the user has cancelled: the note is dropped, no preview.
    const slow = deferred();
    mic.next = { stopWait: slow.promise };
    button();
    await record();
    assert.equal(iconClass(), "dm-voice-encoding");
    assert.equal(label(), "Preparando la nota…");
    mouse($("[role=button]")); // a click while encoding does nothing
    keydown(document.body, "Escape");
    await settle();
    slow.resolve();
    await settle();
    assert.equal($("[role=dialog]"), null);
    assert.equal(toasts().length, 0, "nothing to tell the user");

    // The same, but the stop fails after the cancel: still silent.
    const slowFail = deferred();
    mic.next = { stopWait: slowFail.promise, stopError: new Error("boom") };
    await record();
    keydown(document.body, "Escape");
    await settle();
    slowFail.reject(new Error("boom"));
    await settle();
    assert.equal($("[role=dialog]"), null);
    assert.equal(toasts().length, 0);
});

test("voice: a failure encoding the note warns", async () => {
    mic.next = { stopError: new Error("sin códec") };
    button();
    await record();
    assert.deepEqual(toasts().at(-1), { text: "Nota de voz: sin códec", variant: "critical" });
    assert.equal(label(), "Nota de voz");
    assert.equal($("[role=dialog]"), null);
});

test("voice: Escape with no recording, and other keys, are left alone", async () => {
    button();
    const escape = keydown(document.body, "Escape");
    await settle();
    assert.equal(escape.defaultPrevented, false, "nothing to cancel");
    const other = keydown(document.body, "a");
    await settle();
    assert.equal(other.defaultPrevented, false);
    assert.equal(label(), "Nota de voz");
});
