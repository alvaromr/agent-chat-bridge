// Publishes a recorded voice message: it uploads the Ogg/Opus file through Discord's own CloudUpload and then posts the
// message with the voice-message flag and the attachment's duration and waveform, the way Discord's own recorder does.
// This PUBLISHES, so it runs only from the user's explicit "Enviar" (AGENTS.md, rule 3); plugins/voice/index.tsx never
// calls it on its own.
import { CloudUpload, RestAPI, SnowflakeUtils } from "@plugin-api/discord";
import type { Channel } from "@plugin-api/discordTypes";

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
        cloud.on("error", () => reject(new Error("voice message upload failed")));
        cloud.upload();
    });
}

/** Sends the recording to the channel as a Discord voice message. Called only on the user's explicit confirmation. */
export async function sendVoiceMessage(channel: Channel, { ogg, durationSecs, waveform }: VoiceMessage): Promise<void> {
    const file = new File([ogg as BlobPart], "voice-message.ogg", { type: "audio/ogg" });
    const { filename, uploadedFilename } = await upload(channel.id, file);
    // Discord's RestAPI rejects on an HTTP error, so a resolved call means the message was created; the defensive check
    // covers the unlikely case of a non-2xx response that still resolves.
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
    if (res?.ok === false) throw new Error(res.body?.message ?? `Discord devolvió ${res.status}`);
}
