# The patch keeps the classic Discord opening, against the choice Discord's servers make
- **Practice:** rule 1 of `AGENTS.md`: `mod/` contains only what the own plugins use, with no features of its own.
- **Decision:** Discord's servers can choose Phoenix, its new app, for an account. The classic client then sets
  Discord's launcher to start Phoenix, where no plugin can work, and offers no way back. With the user's yes, asked
  once, agent-chat-bridge keeps the classic one:
  - `inject`, `install` and the scheduled check set the launcher back (`scripts/keep-classic.mjs`), through the helper
    app on macOS 27.
  - Inside Discord, `mod/` turns down the servers' choice from the start (`mod/src/keepClassic.ts`), tells the page that
    nothing is forced (`mod/src/renderer/keepClassic.ts`), and sets the launcher back on quitting. Without this the
    classic client undoes the setting on every start.
- **Value not at stake:** closeness to Discord, whose reason is a patch small enough to review and to adapt. This adds
  one optional patch, two wrapped handlers and one line of one settings file, and changes nothing on the screen.
  Without it there would be no plugins for these accounts.
- **What stays the user's:** nothing changes before the yes, nor after a no. `agent-chat-bridge keep-classic on|off`
  changes the answer. Discord's own switch button still works and turns the answer into a no. A Phoenix that is open is
  closed only on a yes, as that can cut a call.
- **Why not otherwise:** setting the launcher back without changing the client is a tug of war that Discord wins at each
  start, and a separate way to open the classic app leaves the Dock, links and the login opening Phoenix.
- **Limits:** it asks nothing of Discord's servers, so Discord can end it by no longer updating the classic app. A new
  version runs once unpatched on macOS and may choose Phoenix again; whoever opens Discord next, the check or `apply`,
  sets the launcher back first.
- **Decided by:** the owner, 2026-12-17. Revisit if Discord offers these accounts a way to stay, or retires the classic
  app.
