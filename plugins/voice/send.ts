// Publishes a recorded voice message: it uploads the Ogg/Opus file through Discord's own CloudUpload and then posts the
// message with the voice-message flag and the attachment's duration and waveform. This PUBLISHES, so it runs only from
// the user's explicit «Enviar» (AGENTS.md, rule 3); plugins/voice/index.tsx never calls it on its own.
// Derived from Vencord's VoiceMessages plugin (https://github.com/Vendicated/Vencord), Copyright (c) Vendicated and
// contributors; modified since 2026-12-17. GPL-3.0-or-later (LICENSE).
import { CloudUpload, FluxDispatcher, PendingReplyStore, RestAPI, SnowflakeUtils } from "@plugin-api/discord";
import type { Channel } from "@plugin-api/discordTypes";

/** Why a send failed, as the voice note's toast shows it after «No se pudo enviar la nota de voz:». */
const TEXT = {
    uploadFailed: "no se pudo subir el audio",
    rejected: (status: number | undefined) => `Discord la rechazó (${status ?? "sin código"})`
} as const;

/** Discord's message flag that marks a message as a voice message (bit 13). */
const IS_VOICE_MESSAGE = 1 << 13;

export interface VoiceMessage {
    ogg: Uint8Array;
    durationSecs: number;
    waveform: string;
}

/** Uploads the file and resolves with its uploaded name, or rejects if the upload fails. */
function upload(channelId: string, file: File): Promise<{ filename: string; uploadedFilename: string; }> {
    return new Promise((resolve, reject) => {
        const cloud = new CloudUpload({ file, isClip: false, isThumbnail: false, platform: 1 }, channelId, false, 0);
        cloud.on("complete", () => resolve({ filename: cloud.filename, uploadedFilename: cloud.uploadedFilename }));
        cloud.on("error", () => reject(new Error(TEXT.uploadFailed)));
        cloud.upload();
    });
}

/**
 * Sends the recording to the channel as a Discord voice message. Called only on the user's explicit confirmation.
 * A voice message can't be a reply, so a reply the user had open in that chat is closed once the note is sent, as it
 * would be after any message.
 */
export async function sendVoiceMessage(channel: Channel, { ogg, durationSecs, waveform }: VoiceMessage): Promise<void> {
    const file = new File([ogg as BlobPart], "voice-message.ogg", { type: "audio/ogg" });
    const { filename, uploadedFilename } = await upload(channel.id, file);
    // Discord's RestAPI rejects on an HTTP error, so a resolved call means the message was created; the check covers a
    // non-2xx response that still resolves.
    const res = (await RestAPI.post({
        url: `/channels/${channel.id}/messages`,
        body: {
            flags: IS_VOICE_MESSAGE,
            channel_id: channel.id,
            content: "",
            nonce: SnowflakeUtils.fromTimestamp(Date.now()),
            sticker_ids: [],
            type: 0,
            attachments: [{ id: "0", filename, uploaded_filename: uploadedFilename, duration_secs: durationSecs, waveform }]
        }
    })) as { ok?: boolean; status?: number; body?: { message?: string; }; } | undefined;
    if (res?.ok === false) throw new Error(res.body?.message ?? TEXT.rejected(res.status));
    if (PendingReplyStore.getPendingReply(channel.id)) FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId: channel.id });
}
