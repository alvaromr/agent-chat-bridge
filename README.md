# agent-chat-bridge

A bridge between an AI agent and your Discord, with you confirming everything it publishes. A minimal patch of the
official Discord desktop app for macOS and Windows, and experimentally for Linux (Requirements), adds two plugins
backed by a local `claude -p`: Corrector (spelling fixes) and Autorespuesta (reply drafts in the user's tone);
Dictation, which writes what you say into the chat box with a local Whisper model; Nota de voz, which records your
voice and sends it as a Discord voice message; and the `agent-chat-bridge` CLI to use Discord from Claude Code.

## Highlights
- **Claude reads your chats and answers for you.** Ask Claude Code what's new on Discord, to sum up a chat or to
  answer someone: it reads the chats Discord has loaded, leaves the reply ready in the chat box, and sends it only when
  you confirm. In the chats you choose, for one session, it can reply on its own, its messages marked as Claude's
  (`skills/agent-chat-bridge/SKILL.md`, «Auto-reply»). Autorespuesta drafts a reply in your tone from the chat box.
- **Dictate holding Space.** Hold Space in the chat box and speak, as in Claude Code: the text appears phrase by
  phrase and you send it yourself. The model runs on your Mac, and the audio never leaves it (Apple Silicon only).
- **Fix typos with Claude.** The Corrector fixes spelling, accents, misplaced spaces and chat abbreviations in your
  message, or in the last one you sent with Enter on an empty box; a correction that changes your words waits for you
  to review it.
- **Send a voice note.** Record with the «Nota de voz» button, listen to the note and send it as a Discord voice
  message, the playable bubble. It is sent only when you press «Enviar».

## Before you install
- **Discord's terms:** modifying the client breaks Discord's Terms of Service, so your account is at risk.
  agent-chat-bridge keeps the risk low by never automating sends or edits (`AGENTS.md`, rule 3), but it can't remove it.
  A voice note is sent with requests agent-chat-bridge builds itself, not through Discord's own send, so Discord may
  tell it apart.
- **What leaves your machine:** the plugins send the message or the chat lines they work on to your local Claude Code
  (`claude -p`, on your subscription), which processes them on Anthropic's servers. The CLI hands what it reads to the
  Claude Code session that runs it. Dictation's audio never leaves: the model runs on your Mac, in a process denied
  the network. A voice note goes to Discord only when you send it. Nothing else sends chat content anywhere
  (`AGENTS.md`, rule 4).
- **Spanish:** the interface and the default prompts are in Spanish, and the Corrector's prompt targets Spanish
  spelling. Both prompts can be changed in the settings modal.
- agent-chat-bridge is not affiliated with or endorsed by Discord or Anthropic.

## Requirements
- The classic Discord, not Phoenix, its new native app, which the patch can't work in. If Discord has chosen Phoenix for
  your account, `install` asks whether to keep the classic one («Install»).
- Discord (stable), installed where each system keeps it:
  - macOS, tested: in `/Applications`. Since Discord 0.0.424, what is there is a launcher, and the app it starts is
    in `~/Library/Application Support/discord/app-<version>/`: the patch goes there, once Discord has started from it
    unpatched, since macOS won't open a copy patched before its first start.
  - Windows, 64-bit, tested: Discord's own installer, under `%LOCALAPPDATA%\Discord`.
  - Linux, experimental: the `.deb` or the `.tar.gz`, opened once, since on its first start Discord installs itself
    into `~/.config/discord`. The patch, the plugins' loading, the CLI and the dialog opening were checked on Debian
    with Discord 1.0.169; the scheduled check was not (`docs/decisions/linux-untested.md`). The dialogs need
    `zenity` and `notify-send`, and the executable `pgrep` and `libatomic1`, which desktop systems have. Flatpak and
    Snap are not supported.
- Claude Code installed with its native installer, as `~/.local/bin/claude` (`claude.exe` on Windows), and logged in
  (`/login` in `claude`), with `~/.local/bin` on the PATH, as that installer offers. The plugins and the skill use it,
  and `install` stops, saying how to fix it, while it is missing or logged out. Install it with
  `curl -fsSL https://claude.ai/install.sh | bash` on macOS and Linux, or `irm https://claude.ai/install.ps1 | iex` in
  PowerShell on Windows. That PowerShell has to be 64-bit: if the installer says that Claude Code doesn't support 32-bit
  Windows, the terminal opened the 32-bit one; open the 64-bit one with
  `C:\Windows\Sysnative\WindowsPowerShell\v1.0\powershell.exe` and run it there.
- On macOS 26 and earlier, the App Management permission for the terminal you install from (System Settings → Privacy &
  Security → App Management), which macOS asks for before a program changes another app.
- On macOS 27, two permissions for the helper app that `install` sets up (below), and none for the terminal: Discord,
  under that app in System Settings → Privacy & Security → Files & Folders, since that system protects Discord's folder
  from other apps; and App Management. The first `install` changes nothing in Discord: it says which ones are missing
  and opens the settings; run it again once they are on.
- Optional, for Dictation: a Mac with Apple Silicon and macOS 14 or later, the only ones its model's runtime
  (`mlx`) ships for, and the microphone allowed for Discord in macOS's Privacy settings. Without them the rest works,
  and Dictation shows no button.

Nothing else: the release's executable carries what it runs. To work on the repo, see «Develop».

## Install
Ask Claude Code in a terminal to install agent-chat-bridge from this README (on Windows, not Claude's desktop app: see
below), or do it by hand: download your system's executable from the
[latest release](https://github.com/alvaromr/agent-chat-bridge/releases/latest) into `~/.local/bin/`, then, with
Discord closed, run its `install`. Each release has one executable per system:

| System | File |
|---|---|
| macOS, Apple Silicon | `agent-chat-bridge-darwin-arm64` |
| macOS, Intel | `agent-chat-bridge-darwin-x64` |
| Linux, x64 | `agent-chat-bridge-linux-x64` |
| Windows, x64 | `agent-chat-bridge-win-x64.exe` |

On macOS and Linux (here for Apple Silicon; change the file for yours):
```sh
mkdir -p ~/.local/bin && curl -fL -o ~/.local/bin/agent-chat-bridge \
  https://github.com/alvaromr/agent-chat-bridge/releases/latest/download/agent-chat-bridge-darwin-arm64 \
  && chmod +x ~/.local/bin/agent-chat-bridge && agent-chat-bridge install --dictation
```
On Windows, in a PowerShell opened from the Start menu:
```powershell
New-Item -ItemType Directory -Force "$HOME\.local\bin" | Out-Null
Invoke-WebRequest -OutFile "$HOME\.local\bin\agent-chat-bridge.exe" `
  https://github.com/alvaromr/agent-chat-bridge/releases/latest/download/agent-chat-bridge-win-x64.exe
& "$HOME\.local\bin\agent-chat-bridge.exe" install
```
- Download it with the terminal, as above, not with the browser: Apple and Microsoft haven't signed it, so macOS
  blocks, and Windows warns about, an executable a browser downloaded. The first download is checked only by HTTPS;
  every update after it, by the release's signature (below).
- `install` puts its files in agent-chat-bridge's app folder, the Claude Code skill in `~/.claude/skills/`, patches
  Discord and schedules the check that keeps it patched and up to date (below). `--dictation`, only on a Mac with
  Apple Silicon, also installs Dictation's engine and model, about 2.2 GB; drop it to install without Dictation. It
  downloads before it patches, so Discord can stay open until then; run `install` again to finish once it is closed.
- On Windows, don't run `install` from Claude's desktop app (its Code tab). That app is an MSIX package: Windows runs
  what it starts in its container, and keeps what it writes under `%APPDATA%` in the app's private copy, which Discord
  doesn't see, so Discord would fail to start with «Cannot find module …main.js». `install` notices it, says so and
  patches nothing: run it again from a PowerShell opened from the Start menu. Claude Code in a terminal is fine.
- On Windows, security software or a policy may block `schtasks.exe`, which creates the scheduled check (below).
  `install` then starts the check at each sign-in instead, through a value under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` that PowerShell writes, and repeats it every hour while the
  session is open; it says so, and the first check runs at your next sign-in. If that is blocked too, `install`
  patches Discord and says that no check could be set up, and why. Without one, each Discord update removes the patch,
  and the plugins with it, until you close Discord and run `agent-chat-bridge inject`, and new releases aren't
  offered: update by hand («Update»). Once it is allowed, run `install` again.
- On macOS the patch needs the App Management permission (Requirements), and the scheduled re-patch runs in a helper
  app, «Reparchear Discord (agent-chat-bridge)», that needs it too: the install shows it in the Finder and opens that
  setting, where you drag it in and turn it on. On macOS 27 that app does everything that touches Discord's folder:
  the patch, `check-discord`, `uninstall` and the hourly check. The command says that it waits for that app, and for
  how long at most: 5 minutes, or 15 for `check-discord`. What each step did is in
  `~/Library/Logs/agent-chat-bridge-repatch.log`. Its permissions cover whatever its script in the app
  folder runs (`docs/decisions/helper-holds-the-permissions.md`): after an uninstall, remove it from both lists.

Discord is moving accounts to Phoenix, its new app, where the plugins can't work, and gives those it chooses no way back.
The first time `install`, `inject` or the scheduled check finds Discord set to open in Phoenix, a dialog asks whether to
keep the classic one. On a yes, Discord opens in the classic app from then on, even if Discord chooses Phoenix again; if
it is open in Phoenix when the check finds it, the check asks before it restarts it. On a no, nothing is patched and
Phoenix stays. `agent-chat-bridge keep-classic` says what you chose, and `keep-classic on` or `off` changes it; Discord's
own button to switch to Phoenix, where it shows, still works, and counts as a no. This holds only while Discord keeps
the classic app working, and isn't confirmed yet with an account Discord has moved.

After a Discord update, the patch is gone, and the scheduled check puts it back, once the new Discord passes
`agent-chat-bridge check-discord`. With Discord open, one dialog asks first, because it quits Discord and reopens it,
which cuts a call: one yes does everything, and a notification says when it's done. On a no it waits for Discord to be
closed. With Discord closed, it patches it without asking and leaves it closed. On macOS, a new version has to start
once without the patch (Requirements): if Discord runs unpatched with one pending, the same yes starts it, checks it
and patches it, so Discord reopens twice in a couple of minutes. If the patch doesn't fit the new Discord, Discord
stays open without it, and a dialog says so.

The check runs hourly: a LaunchAgent on macOS, which also runs it at login and when Discord changes; a scheduled task
on Windows, or the sign-in value above where tasks are blocked; and systemd user units on Linux, which also run it two
minutes after login. By hand, `agent-chat-bridge inject` patches Discord, with it closed; on
macOS it refuses a version that hasn't started yet, and says so. On macOS 27, if the helper app loses its access to
Discord's folder (Requirements), a dialog says so once, new releases are still offered, and that command says which
permission is missing.

## Update
The same check offers each new release once, with what changed and which Discord it was tested with: on a yes it
downloads your system's executable, installs it only if the release's signature is valid, and reloads Discord. By
hand, download the new executable as in «Install» and run `agent-chat-bridge install` again.

## Uninstall
`agent-chat-bridge uninstall` removes the scheduled check, the patch, the skill and the files, Dictation's engine
included; your settings stay in the app folder, and Dictation's model in the Hugging Face cache. Then delete the
executable, as it says.

## Use
- Each plugin adds a button to the chat box, left of the gift icon.
- Right-click one of those buttons to open the settings at that plugin's tab. The keyboard shortcuts (Corrector's
  Enter on an empty box, Dictation's Space) each have a setting to turn them off; the buttons stay. Dictation's
  button shows only where its engine and a model are installed; elsewhere its settings tab says what is missing.
- Dictation: click the microphone, or hold Space in the chat box, as in Claude Code: the first two spaces are typed,
  and the dictation starts at the fifth press and stops when you let go. Click again, or tap Space, to stop a
  dictation started with the button; Escape drops it and puts the box back as it was. The text appears phrase by
  phrase and is never sent: you send it with Enter. Its settings pick the model among the ones on disk, the words
  Whisper should know, replacements for what it still gets wrong, and whether to drop the final period, the capital
  that opens each sentence and the opening `¿` and `¡` (dropped by default).
- Nota de voz: click the «Nota de voz» button to start recording and click it again to stop; Escape, or leaving the
  chat, drops the recording. At 10 minutes it stops by itself. A preview opens with the note's length and a player:
  «Enviar» sends it to that chat as a Discord voice message, and closes a reply you had open there, since a voice
  message can't be one; «Descartar» drops it. Nothing is sent until you press «Enviar». Its only setting turns off the
  recording's noise reduction, on by default.
- Claude starts the messages it writes as itself with «🤖 »; if you don't want that, say so in your `CLAUDE.md`.
- Settings are saved in `settings.json` in the app folder: `~/Library/Application Support/agent-chat-bridge/` on macOS,
  `%APPDATA%\agent-chat-bridge\` on Windows and `~/.config/agent-chat-bridge/` on Linux. If that file can't be read, it
  is moved aside as `settings.json.unreadable-<ms>` and a dialog says so.

## Develop
A clone runs agent-chat-bridge from its own files, built on your machine. It needs Node (version in `.node-version`),
pnpm (version in `package.json`) and git; for the gate (`pnpm check`), `gitleaks` at the version in
`scripts/secrets.mjs` (`brew install gitleaks` on a Mac) and, on an Apple Silicon Mac, [uv](https://docs.astral.sh/uv/)
(version in `dictation/worker/pyproject.toml`), which also installs Dictation's engine. On Windows, run the commands
in Git Bash. With Discord closed:
```sh
git clone https://github.com/alvaromr/agent-chat-bridge.git && cd agent-chat-bridge \
  && pnpm install --frozen-lockfile && pnpm bootstrap && pnpm inject && pnpm repatch install && pnpm links
dictation/worker/.venv/bin/hf download mlx-community/whisper-large-v3-turbo   # Dictation's model, ~1.6 GB
```
`pnpm bootstrap` sets the hooks, builds and installs Dictation's engine where it can run; `pnpm links` links the CLI
into `~/.local/bin/` and its skill into `~/.claude/skills/`. A clone checked out at a release tag, with no local
changes, is offered each new release's tag; a development clone is never updated.
```sh
pnpm check      # the gate before each commit (AGENTS.md, «Commands»)
pnpm build      # then restart Discord
pnpm live       # the CLI against the running Discord, read-only (docs/debugging.md, method 4)
```

## Read next
- `AGENTS.md`: structure, commands, rules and the mandatory review.
- `docs/debugging.md`: how to verify a failure in the running Discord.
- `agent-chat-bridge --help`: the CLI.
- `CHANGELOG.md`: what changed in each release.
- `SECURITY.md`: how to report a vulnerability.

## License
GPL-3.0-or-later (`LICENSE`). `mod/` was first derived from [Vencord](https://github.com/Vendicated/Vencord), by
Vendicated and contributors, under the same license; each file that still holds derived code says so at its top.
