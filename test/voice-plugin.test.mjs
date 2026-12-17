// @vitest-environment happy-dom
// The Nota de voz plugin (plugins/voice/index.tsx) on a fake Discord, with the recorder and the sender faked: its chat
// box button, recording and stopping, the preview the user confirms or discards, Escape, and every way a recording
// ends. Run with `pnpm test`.
import "./fake-native.mjs";

import assert from "node:assert/strict";

import { beforeAll, beforeEach, test, vi } from "vitest";

import { $, keydown, mouse, render } from "./dom.mjs";
import { channel, openModal, reset, showToast, state } from "./fake-discord.mjs";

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
});

/** The chat box button, as Discord renders it in the main chat. */
function button(isMainChat = true) {
    render(React.createElement(/** @type {any} */ (voice.chatBarButton.render), { isMainChat, channel: { id: "1" } }));
    return $("[role=button]");
}
const label = () => $("[role=button]")?.getAttribute("aria-label");
const iconClass = () => $("[role=button] svg")?.getAttribute("class");
const primary = () => $('[data-variant="primary"]');
const secondary = () => $('[data-variant="secondary"]');

test("voice: no button outside the main chat box", () => {
    button(false);
    assert.equal($("[role=button]"), null);
});

test("voice: records, previews with a playable note, and sends it on «Enviar»", async () => {
    button();
    assert.equal(label(), "Nota de voz");
    mouse($("[role=button]"));
    await settle();
    assert.match(label(), /^Grabando/);
    assert.equal(iconClass(), "dm-voice-recording");
    assert.equal(mic.recordings.length, 1);
    assert.equal(mic.recordings[0].process, true, "noise reduction on by default");

    mouse($("[role=button]"));
    await settle();
    assert.equal(mic.recordings[0].stopped, 1);
    assert.equal(label(), "Nota de voz", "back to idle once the preview is up");
    const dialog = $("[role=dialog]");
    assert.ok(dialog, "the preview opened");
    assert.match($("[role=dialog] p").textContent, /Duración 1:05/);
    assert.equal($("[role=dialog] audio").getAttribute("src"), "blob:voice");

    mouse(primary());
    await settle();
    assert.equal(sender.calls.length, 1);
    assert.equal(sender.calls[0].channelId, "1");
    assert.equal(sender.calls[0].voice.waveform, "AQID");
    assert.deepEqual(toasts(), [{ text: "Enviando la nota de voz…" }, { text: "Nota de voz enviada", variant: "success" }]);
    assert.equal($("[role=dialog]"), null, "the preview closed");
    assert.equal(revoke.mock.calls.length, 1, "the blob URL freed");
});

test("voice: «Descartar» drops the note without sending", async () => {
    button();
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
    mouse(secondary());
    await settle();
    assert.equal(sender.calls.length, 0);
    assert.equal($("[role=dialog]"), null);
    assert.equal(revoke.mock.calls.length, 1);
});

test("voice: a failed send keeps the preview open and warns", async () => {
    sender.fail = new Error("sin permiso");
    button();
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
    mouse(primary());
    await settle();
    assert.equal(sender.calls.length, 1);
    assert.deepEqual(toasts().at(-1), { text: "No se pudo enviar la nota de voz: sin permiso", variant: "critical" });
    assert.ok($("[role=dialog]"), "the preview stays so the user can retry or discard");
    mouse(secondary());
    await settle();
});

test("voice: clicking «Enviar» again while it sends does nothing", async () => {
    sender.block = deferred();
    button();
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
    mouse(primary());
    await settle();
    assert.equal($('[data-variant="primary"]').textContent, "Enviando…");
    mouse(primary());
    await settle();
    assert.equal(sender.calls.length, 1, "the second click is ignored");
    sender.block.resolve();
    await settle();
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
    assert.match(label(), /^Grabando/);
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

test("voice: a chat closed while encoding gets no preview", async () => {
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
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
    assert.equal(iconClass(), "dm-voice-encoding");
    mouse($("[role=button]"), "click"); // a click while encoding does nothing
    keydown(document.body, "Escape");
    await settle();
    slow.resolve();
    await settle();
    assert.equal($("[role=dialog]"), null);
    assert.equal(toasts().length, 0, "nothing to tell the user");

    // The same, but the stop fails after the cancel: still silent.
    const slowFail = deferred();
    mic.next = { stopWait: slowFail.promise, stopError: new Error("boom") };
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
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
    mouse($("[role=button]"));
    await settle();
    mouse($("[role=button]"));
    await settle();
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
