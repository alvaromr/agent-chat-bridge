// Voice note into Discord: the «Nota de voz» button in the chat box records the user's voice and, after they listen to it
// and press «Enviar», sends it as a Discord voice message (the playable bubble), never on its own (AGENTS.md, rule 3).
// The recording belongs to the chat it started in: leaving that chat discards it, so the note can only go where the
// user was when they recorded and stopped it. The recording is encoded to Ogg/Opus and uploaded through Discord's own
// CloudUpload (plugins/voice/send.ts).
import { ChatBarButton, type ChatBarButtonFactory } from "@plugin-api/chatButtons";
import { ChannelStore, FluxDispatcher, Modal, openModal, showToast, useEffect, useState } from "@plugin-api/discord";
import type { Channel, RenderModalProps } from "@plugin-api/discordTypes";
import { log } from "@plugin-api/log";
import definePlugin, { type IconComponent, OptionType } from "@plugin-api/plugin";
import { definePluginSettings } from "@plugin-api/settings";

import { reportFailure } from "../shared";
import { type Recording, startRecording } from "./capture";
import { sendVoiceMessage, type VoiceMessage } from "./send";
import style from "./styles.css";

type Phase = "idle" | "recording" | "encoding";

/** The longest note: at this length the recording stops by itself and the preview opens, as if the user had stopped it. */
const MAX_MINUTES = 10;

const settings = definePluginSettings({
    noiseReduction: {
        type: OptionType.BOOLEAN,
        description: "Reducir el ruido de fondo y el eco al grabar (desactívalo para un sonido más crudo)",
        default: true
    }
});

const err = (e: unknown) => e instanceof Error ? e.message : String(e);
/** A length in seconds as m:ss. */
const mmss = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** The button's tooltip in each phase, and the texts of the preview and its toasts. */
const TEXT = {
    phase: {
        idle: "Nota de voz",
        recording: `Grabando (hasta ${MAX_MINUTES} min): pulsa para parar (Escape cancela)`,
        encoding: "Preparando la nota…"
    } satisfies Record<Phase, string>,
    previewTitle: "Nota de voz",
    duration: (seconds: number) => `Duración ${mmss(seconds)}. Escúchala y envíala, o descártala.`,
    send: "Enviar",
    sending: "Enviando…",
    discard: "Descartar",
    sendingToast: "Enviando la nota de voz…",
    sent: "Nota de voz enviada",
    sendFailed: (error: string) => `No se pudo enviar la nota de voz: ${error}`,
    failed: (error: string) => `Nota de voz: ${error}`,
    noMicrophone: (error: string) => `Nota de voz: no se pudo abrir el micrófono: ${error}`,
    leftChat: "Nota de voz descartada: has cambiado de chat.",
    limit: `La nota de voz llegó a ${MAX_MINUTES} minutos y se ha parado.`
} as const;

const WaveIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} className={className}>
        <g fill="currentColor">
            <rect x="3" y="10" width="2" height="4" rx="1" />
            <rect x="7" y="7" width="2" height="10" rx="1" />
            <rect x="11" y="4" width="2" height="16" rx="1" />
            <rect x="15" y="7" width="2" height="10" rx="1" />
            <rect x="19" y="10" width="2" height="4" rx="1" />
        </g>
    </svg>
);

let phase: Phase = "idle";
const phaseListeners = new Set<() => void>();
function setPhase(next: Phase) {
    phase = next;
    for (const listener of phaseListeners) listener();
}

interface Session {
    channelId: string;
    /** The microphone, once it has opened; null while it is still opening. */
    recording: Recording | null;
    /** The stop at the length limit, set once the microphone has opened. */
    limit?: ReturnType<typeof setTimeout>;
}
// Only the button opens a session, and only while idle; the button, Escape, leaving the chat and the length limit close it.
let session: Session | null = null;

/** Closes the session: back to idle, without the stop at the length limit or the watch on the chat. */
function end(s: Session) {
    clearTimeout(s.limit);
    FluxDispatcher.unsubscribe("CHANNEL_SELECT", onChannelSelect);
    session = null;
    setPhase("idle");
}

/** A failure while recording (after it started): drops the session and tells the user. */
function fail(e: unknown) {
    log.error(`Voice recording failed: ${err(e)}`);
    if (!session) return;
    end(session);
    showToast({ text: TEXT.failed(err(e)), variant: "critical" });
}

/** Opens the microphone and starts recording. */
async function begin(channelId: string) {
    // Watched only while recording: Discord's dispatcher isn't loaded yet when the plugins start.
    FluxDispatcher.subscribe("CHANNEL_SELECT", onChannelSelect);
    const s: Session = { channelId, recording: null };
    session = s;
    setPhase("recording");
    let recording: Recording;
    try {
        recording = await startRecording(fail, settings.store.noiseReduction);
    } catch (e) {
        if (session === s) end(s);
        return showToast({ text: TEXT.noMicrophone(err(e)), variant: "critical" });
    }
    // Stopped or cancelled while the microphone was opening: drop what just opened.
    if (session !== s) return recording.cancel();
    s.recording = recording;
    s.limit = setTimeout(() => {
        showToast({ text: TEXT.limit });
        stop().catch(reportFailure);
    }, MAX_MINUTES * 60_000);
}

/** Ends the recording and shows the preview; before the microphone opened, it just drops the session. */
async function stop() {
    const s = session!;
    if (!s.recording) return end(s);
    clearTimeout(s.limit);
    setPhase("encoding");
    let voice: VoiceMessage;
    try {
        voice = await s.recording.stop();
    } catch (e) {
        log.error(`Voice note encoding failed: ${err(e)}`);
        // Silent if the user cancelled while it was encoding (the session is already gone).
        if (session === s) {
            end(s);
            showToast({ text: TEXT.failed(err(e)), variant: "critical" });
        }
        return;
    }
    // Cancelled while it was encoding: nothing to preview.
    if (session !== s) return;
    end(s);
    preview(s.channelId, voice);
}

/** Escape, leaving the chat, or clicking while the microphone opens: drops the recording and frees the microphone. */
function cancel() {
    const s = session!;
    end(s);
    // When the microphone is still opening, begin() frees it as soon as it arrives.
    if (s.recording) s.recording.cancel();
}

/** The preview the user confirms: the recorded note to listen to, and «Enviar» or «Descartar». */
function Preview({ onClose, channel, voice, url }: RenderModalProps & { channel: Channel; voice: VoiceMessage; url: string; }) {
    const [sending, setSending] = useState(false);
    // Frees the blob URL once the preview closes, however it closes.
    useEffect(() => () => URL.revokeObjectURL(url), [url]);

    // Rule 3: the message is published only here, from the user's explicit click.
    const send = async () => {
        setSending(true);
        showToast({ text: TEXT.sendingToast });
        try {
            await sendVoiceMessage(channel, voice);
        } catch (e) {
            setSending(false);
            return showToast({ text: TEXT.sendFailed(err(e)), variant: "critical" });
        }
        showToast({ text: TEXT.sent, variant: "success" });
        onClose();
    };

    // While it sends there is nothing to discard: «Descartar» goes away and the modal's close button waits for the send
    // to end. A close Discord's modal layer does itself (Escape) only hides the preview; the send still ends in its toast.
    const ignore = () => { };
    return (
        <Modal
            transitionState={1}
            onClose={sending ? ignore : onClose}
            title={TEXT.previewTitle}
            subtitle={TEXT.duration(voice.durationSecs)}
            actions={sending
                ? [{ text: TEXT.sending, variant: "primary", onClick: ignore }]
                : [
                    { text: TEXT.send, variant: "primary", onClick: () => void send().catch(reportFailure) },
                    { text: TEXT.discard, variant: "secondary", onClick: onClose }
                ]}
        >
            <audio controls src={url} />
        </Modal>
    );
}

/** Builds the playable preview of the recording and opens it. */
function preview(channelId: string, voice: VoiceMessage) {
    const channel = ChannelStore.getChannel(channelId);
    // The chat is gone (deleted while encoding): nothing to send it to.
    if (!channel) return;
    const url = URL.createObjectURL(new Blob([voice.ogg as BlobPart], { type: "audio/ogg" }));
    openModal(props => <Preview {...props} channel={channel} voice={voice} url={url} />);
}

function usePhase() {
    const [current, setCurrent] = useState(phase);
    useEffect(() => {
        const listener = () => setCurrent(phase);
        phaseListeners.add(listener);
        // Stryker disable next-line ArrowFunction: it only stops updating a button no longer on screen, which React ignores.
        return () => void phaseListeners.delete(listener);
        // Stryker disable next-line ArrayDeclaration: an empty dependency list runs the effect once.
    }, []);
    return current;
}

const VoiceButton: ChatBarButtonFactory = ({ isMainChat, channel }) => {
    const current = usePhase();
    if (!isMainChat) return null;
    const onClick = () => {
        if (phase === "idle") begin(channel.id).catch(reportFailure);
        else if (phase === "recording") stop().catch(reportFailure);
        // While it encodes, the button waits.
    };
    return (
        <ChatBarButton tooltip={TEXT.phase[current]} onClick={onClick}>
            <WaveIcon className={`dm-voice-${current}`} />
        </ChatBarButton>
    );
};

/** Discord's action when the user opens a chat: one other than the recording's discards it. Subscribed only while a
 * session is open (begin() to end()). */
function onChannelSelect({ channelId }: { channelId?: string | null; }) {
    if (channelId === session!.channelId) return;
    cancel();
    showToast({ text: TEXT.leftChat });
}

export default definePlugin({
    name: "Nota de voz",
    description: "Graba tu voz con el botón «Nota de voz» y, tras escucharla, la envía como mensaje de voz de Discord. Nunca envía sola.",
    settings,
    style,

    chatBarButton: {
        icon: WaveIcon,
        render: VoiceButton
    },

    start() {
        document.addEventListener("keydown", e => {
            if (e.key === "Escape" && session) {
                e.preventDefault();
                e.stopImmediatePropagation();
                cancel();
            }
        }, true);
    }
});
