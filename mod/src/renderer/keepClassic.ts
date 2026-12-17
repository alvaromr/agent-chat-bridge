// The page's side of keeping the classic Discord (mod/src/keepClassic.ts): Discord's page gets no order to move to
// Phoenix, where the user said yes to staying. Without this, its update button would take the user there too. The
// switch in Discord's settings doesn't depend on that order, so it still works. Optional: Discord may drop the
// experiment at any time, and the main process's side holds without this one.
import { patches } from "./webpack";

patches.push({
    name: "seguir en el Discord clásico",
    // The experiment through which Discord's servers choose the app: its variant 1 forces Phoenix.
    find: "1:{forcedClient:",
    match: /(?<=1:\{forcedClient:)\i\.\i\.PHOENIX/,
    replace: "window.AgentChatBridgeNative.keepsClassic()?null:$&",
    optional: true
});
