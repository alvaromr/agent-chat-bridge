// @vitest-environment happy-dom
// Sending a recorded note as a Discord voice message (plugins/voice/send.ts): it uploads the Ogg/Opus file through
// CloudUpload and posts the message with the voice flag, the duration and the waveform. Run with `pnpm test`.
import assert from "node:assert/strict";

import { beforeEach, test, vi } from "vitest";

import { cloudUploads, failNextUpload, FluxDispatcher, reset, RestAPI, state } from "./fake-discord.mjs";

vi.mock("../mod/src/plugin-api/discord.ts", () => import("./fake-discord.mjs"));

const { sendVoiceMessage } = await import("../plugins/voice/send.ts");

beforeEach(reset);

const voice = { ogg: new Uint8Array([1, 2, 3]), durationSecs: 2.5, waveform: "AQID" };
const chat = /** @type {any} */ ({ id: "42" });

test("send: uploads the Ogg file and posts the message as a voice message", async () => {
    await sendVoiceMessage(chat, voice);

    assert.equal(cloudUploads.length, 1);
    assert.equal(cloudUploads[0].filename, "voice-message.ogg");
    assert.equal(cloudUploads[0].channelId, "42");

    assert.equal(RestAPI.post.mock.calls.length, 1);
    const [{ url, body }] = RestAPI.post.mock.calls[0];
    assert.equal(url, "/channels/42/messages");
    assert.deepEqual({ ...body, nonce: undefined }, {
        flags: 1 << 13, // the voice-message flag
        channel_id: "42",
        content: "",
        nonce: undefined,
        sticker_ids: [],
        type: 0,
        attachments: [{ id: "0", filename: "voice-message.ogg", uploaded_filename: "uploaded/voice-message.ogg", duration_secs: 2.5, waveform: "AQID" }]
    });
    assert.match(body.nonce, /^nonce-\d+$/);
    assert.equal(FluxDispatcher.dispatch.mock.calls.length, 0, "no reply to close");
});

test("send: a reply open in that chat is closed once the note is sent", async () => {
    state.pendingReplies.set("42", { message: { id: "7" } });
    state.pendingReplies.set("43", { message: { id: "8" } });
    await sendVoiceMessage(chat, voice);
    assert.deepEqual(FluxDispatcher.dispatch.mock.calls, [[{ type: "DELETE_PENDING_REPLY", channelId: "42" }]]);
});

test("send: a failed upload rejects in Spanish and posts nothing", async () => {
    failNextUpload();
    state.pendingReplies.set("42", { message: { id: "7" } });
    await assert.rejects(sendVoiceMessage(chat, voice), { message: "no se pudo subir el audio" });
    assert.equal(RestAPI.post.mock.calls.length, 0);
    assert.equal(FluxDispatcher.dispatch.mock.calls.length, 0, "the reply stays for a retry");
});

test("send: a response with no body still resolves", async () => {
    RestAPI.post.mockResolvedValueOnce(undefined);
    await sendVoiceMessage(chat, voice);
});

test("send: an error response rejects with Discord's message, or with its status in Spanish", async () => {
    RestAPI.post.mockResolvedValueOnce({ ok: false, status: 400, body: { message: "Cannot send voice messages in this channel" } });
    await assert.rejects(sendVoiceMessage(chat, voice), { message: "Cannot send voice messages in this channel" });
    RestAPI.post.mockResolvedValueOnce({ ok: false, status: 500 });
    await assert.rejects(sendVoiceMessage(chat, voice), { message: "Discord la rechazó (500)" });
    RestAPI.post.mockResolvedValueOnce({ ok: false });
    await assert.rejects(sendVoiceMessage(chat, voice), { message: "Discord la rechazó (sin código)" });
});
