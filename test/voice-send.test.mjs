// @vitest-environment happy-dom
// Sending a recorded note as a Discord voice message (plugins/voice/send.ts): it uploads the Ogg/Opus file through
// CloudUpload and posts the message with the voice flag, the duration and the waveform. Run with `pnpm test`.
import assert from "node:assert/strict";

import { beforeEach, test, vi } from "vitest";

import { cloudUploads, failNextUpload, reset, RestAPI } from "./fake-discord.mjs";

vi.mock("../mod/src/plugin-api/discord.ts", () => import("./fake-discord.mjs"));

const { sendVoiceMessage } = await import("../plugins/voice/send.ts");

beforeEach(reset);

const voice = { ogg: new Uint8Array([1, 2, 3]), durationSecs: 2.5, waveform: "AQID" };

test("send: uploads the Ogg file and posts the message as a voice message", async () => {
    await sendVoiceMessage(/** @type {any} */ ({ id: "42" }), voice);

    assert.equal(cloudUploads.length, 1);
    assert.equal(cloudUploads[0].filename, "voice-message.ogg");
    assert.equal(cloudUploads[0].channelId, "42");

    assert.equal(RestAPI.post.mock.calls.length, 1);
    const [{ url, body }] = RestAPI.post.mock.calls[0];
    assert.equal(url, "/channels/42/messages");
    assert.equal(body.flags, 1 << 13, "the voice-message flag");
    assert.equal(body.channel_id, "42");
    assert.equal(body.content, "");
    assert.match(body.nonce, /^nonce-\d+$/);
    assert.deepEqual(body.attachments, [{
        id: "0",
        filename: "voice-message.ogg",
        uploaded_filename: "uploaded/voice-message.ogg",
        duration_secs: 2.5,
        waveform: "AQID"
    }]);
});

test("send: a failed upload rejects and posts nothing", async () => {
    failNextUpload();
    await assert.rejects(sendVoiceMessage(/** @type {any} */ ({ id: "42" }), voice), { message: "voice message upload failed" });
    assert.equal(RestAPI.post.mock.calls.length, 0);
});

test("send: a response with no body still resolves", async () => {
    RestAPI.post.mockResolvedValueOnce(undefined);
    await sendVoiceMessage(/** @type {any} */ ({ id: "42" }), voice);
});

test("send: an error response rejects with Discord's message", async () => {
    RestAPI.post.mockResolvedValueOnce({ ok: false, status: 400, body: { message: "Mensaje de voz no válido" } });
    await assert.rejects(sendVoiceMessage(/** @type {any} */ ({ id: "42" }), voice), { message: "Mensaje de voz no válido" });
});

test("send: an error response with no message falls back to the status", async () => {
    RestAPI.post.mockResolvedValueOnce({ ok: false, status: 500 });
    await assert.rejects(sendVoiceMessage(/** @type {any} */ ({ id: "42" }), voice), { message: "Discord devolvió 500" });
});
