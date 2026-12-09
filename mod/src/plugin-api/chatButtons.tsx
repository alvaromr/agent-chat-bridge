// Buttons left of the gift icon in the chat box: the patch that makes room for them, and the button component.
// Derived from Vencord (https://github.com/Vendicated/Vencord), Copyright (c) Vendicated and contributors; modified
// since 2026-10-29. GPL-3.0-or-later (LICENSE).
import type { Context, JSX, MouseEventHandler, ReactNode } from "react";

import { API_REF, chatBarButtons } from "../renderer/registry";
import { openSettingsModal } from "../renderer/SettingsModal";
import { findCssClasses, patches } from "../renderer/webpack";
import { Clickable, React, Tooltip } from "./discord";
import type { Channel } from "./discordTypes";
import { ErrorBoundary } from "./ErrorBoundary";

export interface ChatBarProps {
    channel: Channel;
    disabled: boolean;
    isEmpty: boolean;
    type: { analyticsName: string; };
}

export type ChatBarButtonFactory = (props: ChatBarProps & { isMainChat: boolean; isAnyChat: boolean; }) => JSX.Element | null;

patches.push({
    name: "botones de la caja de texto",
    find: '},"sticker")',
    match: /0===(\i)\.length(?=.{0,25}?\(0,\i\.jsxs?\)\(.{0,75}?children:\1)/,
    replace: `(${API_REF}._injectButtons($1,arguments[0]),$&)`
});

// The plugin whose button renders inside, so a right click opens the settings at its tab. Created on first render:
// Discord's React is only found once its webpack modules load.
let pluginContext: Context<string | undefined> | undefined;
const PluginContext = () => pluginContext ??= React.createContext<string | undefined>(undefined);

function ChatBarButtons(props: ChatBarProps) {
    const { analyticsName } = props.type;
    const { Provider } = PluginContext();
    return (
        <>
            {Array.from(chatBarButtons, ([key, Button]) => (
                <ErrorBoundary key={key} name={key}>
                    <Provider value={key}>
                        <Button {...props} isMainChat={analyticsName === "normal"} isAnyChat={["normal", "sidebar"].includes(analyticsName)} />
                    </Provider>
                </ErrorBoundary>
            ))}
        </>
    );
}

/** Called from Discord's patched chat box with its button list. */
export function _injectButtons(buttons: ReactNode[], props: ChatBarProps) {
    if (props.disabled || buttons.length === 0) return;
    buttons.unshift(<ChatBarButtons key="plugin-chat-buttons" {...props} />);
}

/** The tooltip of a button that opens the settings with a right click. */
const TEXT = {
    withSettings: (tooltip: string) => `${tooltip} · clic derecho: ajustes`
};

export interface ChatBarButtonProps {
    children: ReactNode;
    tooltip: string;
    onClick: MouseEventHandler;
    /** Defaults to opening the mod settings at the plugin's tab. */
    onContextMenu?: MouseEventHandler;
}

let classes: { wrapper: Record<"button" | "buttonWrapper" | "notificationDot", string>; textArea: Record<"buttonContainer" | "channelTextArea" | "button", string>; } | undefined;

export function ChatBarButton({ children, tooltip, onClick, onContextMenu }: ChatBarButtonProps) {
    const plugin = React.useContext(PluginContext());
    const { wrapper, textArea } = classes ??= {
        wrapper: findCssClasses("button", "buttonWrapper", "notificationDot"),
        textArea: findCssClasses("buttonContainer", "channelTextArea", "button")
    };
    const text = onContextMenu ? tooltip : TEXT.withSettings(tooltip);

    return (
        <ErrorBoundary name={tooltip}>
            <Tooltip text={text}>
                {({ onMouseEnter, onMouseLeave }) => (
                    <div className={`expression-picker-chat-input-button ${textArea.buttonContainer}`}>
                        <Clickable
                            aria-label={tooltip}
                            onMouseEnter={onMouseEnter}
                            onMouseLeave={onMouseLeave}
                            className={`${wrapper.button} ${textArea.button}`}
                            onClick={onClick}
                            onContextMenu={onContextMenu ?? (() => openSettingsModal(plugin))}
                        >
                            <div className={wrapper.buttonWrapper}>{children}</div>
                        </Clickable>
                    </div>
                )}
            </Tooltip>
        </ErrorBoundary>
    );
}
