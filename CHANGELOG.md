# Changelog
What changes for whoever installs agent-chat-bridge, per version. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [SemVer](https://semver.org/):
`pnpm release` moves the entries under `[Unreleased]` to the new version, opened by the Discord it was tested with.

## [Unreleased]

## [0.9.0] - 2026-12-21

Tested with Discord 0.0.429 for macOS, stable web client build 698700.

### Changed
- Saving the settings drops the saved values of a plugin or setting that no longer exists.

### Removed
- Nota de voz: Discord's desktop app now records and sends voice messages itself, from the «+» in the chat box,
  «Grabar un mensaje de voz», through its own send; Discord is turning it on account by account. Nota de voz's
  noise-reduction setting is dropped the next time you save the settings.

## [0.8.0] - 2026-12-18

Tested with Discord 0.0.428 for macOS, stable web client build 697750.

### Added
- Nota de voz: the «Nota de voz» button in the chat box records your voice and, after you listen to it, sends it as a
  Discord voice message (the playable bubble, with its waveform and length). It is sent only when you press «Enviar»
  in its preview. Leaving the chat or pressing Escape drops the recording, and at 10 minutes it stops by itself. The
  audio stays in memory and is never written to disk. A setting turns the recording's noise reduction off. It is sent
  with requests built here, not through Discord's own send, so Discord may tell it apart (README, «Before you
  install»).

## [0.7.1] - 2026-12-18

Tested with Discord 0.0.428 for macOS, stable web client build 696846.

### Fixed
- On Windows, opening Discord while it was already running showed an error, "listen EADDRINUSE", as a crash of
  Discord's main process. A second Discord, or one started while the previous one still quits, now waits and serves the
  CLI once the other has quit. On macOS and Linux it no longer takes the running Discord's socket away. If the CLI
  can't reach Discord for any other reason, Discord now says so and how to fix it.

## [0.7.0] - 2026-12-17

Tested with Discord 0.0.428 for macOS, stable web client build 696846.

### Added
- Discord is moving accounts to Phoenix, its new native app, where the plugins can't work. If it chose Phoenix for
  yours, `install`, `inject` and the scheduled check now ask once whether to keep the classic Discord. On a yes it opens
  in the classic one from then on, even if Discord chooses Phoenix again; on a no nothing is patched and Phoenix stays.
  Discord's own button to switch to Phoenix still works. New, and not yet confirmed with an account Discord has moved.
- `agent-chat-bridge keep-classic` says what you chose, and `keep-classic on` or `off` changes it.

### Changed
- `check-discord` is several times faster: it opens only the files it needs from Discord's cache, instead of all of them
  three times.

### Fixed
- On macOS, `install` and `inject` asked to restart Discord again and again when what ran was Phoenix. They now also
  recognise Discord where macOS lists its processes without their path, and say so when it runs from a version other than
  the one to patch.
- On macOS 27, a command that waits for the helper app «Reparchear Discord (agent-chat-bridge)» could wait forever and
  print nothing. It now says that it waits, stops after 5 minutes (15 for `check-discord`) and says what to do, and the
  app writes to the log what each step did. The scheduled check no longer waits forever for `check-discord` either, nor
  `install` for Claude Code.

## [0.6.0] - 2026-12-17

Tested with Discord 0.0.428 for macOS, stable web client build 696846.

### Added
- Support for macOS 27, new and not yet confirmed on a Mac with macOS 27. That system lets the user open Discord's
  folder only to an app, never to a command, so the helper app «Reparchear Discord (agent-chat-bridge)» does all that
  touches it: `install`'s patch, `inject`, `uninject`, `check-discord`, `uninstall` and the scheduled check. It needs
  Discord turned on under Files & Folders, and App Management; the terminal needs nothing. `install` says so and opens
  the settings. Other systems, macOS 26 included, work as before.

### Changed
- `uninstall` removes the patch before the scheduled check, so when the patch can't be removed, as with Discord open,
  everything stays in place to try again.

### Security
- The executables carry Node 26.15.0, which fixes security flaws in the TLS and HTTP they download releases with. Each
  release's signature was checked all along, so none of those flaws could install another program.

## [0.5.3] - 2026-12-17

Tested with Discord 0.0.428 for macOS, stable web client build 696846.

### Added
- Claude starts the messages it writes as itself, not for you, with «🤖 ».

### Fixed
- On macOS 27, which protects Discord's folder from other apps, `install`, `uninstall`, `inject` and `uninject` change
  nothing while they can't read it, and say how to allow it in System Settings, instead of failing with a stack trace.
  The scheduled check says it once, instead of failing every hour, and still offers the new releases. Earlier versions
  don't offer them there: update by hand (README, «Update»). Whether the patch works on macOS 27 isn't tested yet.

## [0.5.2] - 2026-12-17

Tested with Discord 0.0.428 for macOS, stable web client build 696846.

### Fixed
- The scheduled check no longer stays stuck when GitHub stops answering, as a connection cut while the computer sleeps
  can: it gives up on the releases after a minute and tries again on its next run. Stuck, it kept every later check
  from running, so a Discord update stayed unpatched.

## [0.5.1] - 2026-12-16

Tested with Discord 0.0.427 for macOS, stable web client build 695694.

### Changed
- On Windows, where security software or a policy blocks scheduled tasks, the check starts at each sign-in and repeats
  every hour while the session is open, instead of not running at all; `install` says so. `uninstall` removes it, and
  a later `install` that can create the task moves back to it.

## [0.5.0] - 2026-12-16

Tested with Discord 0.0.427 for macOS, stable web client build 695694.

### Changed
- Windows, 64-bit, is no longer experimental: everything but Dictation, which stays on Apple Silicon Macs, is tested
  there. Linux stays experimental.
- `install` first checks that Claude Code is installed where the plugins run it and logged in, and otherwise stops,
  saying how to install it and that `/login` is needed. The Corrector and Autorespuesta used to fail only once used.

### Fixed
- On Windows, `install`, `inject` and `repatch install` run from Claude's desktop app, whose container keeps what they
  write under `%APPDATA%` in a private copy, refuse and say to run them from a PowerShell opened from the Start menu.
  Before, they patched Discord, which then failed to start with «Cannot find module …main.js».
- When the scheduled check can't be set up, as when Windows blocks `schtasks.exe`, `install` says so, why,
  and what it costs: the patch isn't restored after a Discord update and new releases aren't offered. It used to end
  with an internal error.
- The README says how to install Claude Code on Windows from a 64-bit PowerShell, which its installer needs, and where
  the settings are on each system.

## [0.4.5] - 2026-12-14

Tested with Discord 0.0.427 for macOS, stable web client build 693686.

### Changed
- After a Discord update, one yes in one dialog does everything. On macOS, when Discord runs without the patch and
  already has another version pending, which has to start once before it can be patched, that yes also restarts Discord
  into it, checks it and patches it. The check waited in silence, so the plugins stayed missing until you restarted
  Discord.
- With Discord closed, the scheduled check patches it without asking, as there is no call to cut, and leaves it closed,
  also when it installs a new release.
- After «Ahora no», the check patches Discord once it is closed, instead of leaving it to `agent-chat-bridge inject`.
- The check goes on by itself when what stopped it is gone: a patch that didn't fit the new Discord, one that couldn't
  be put, or, in a clone, uncommitted changes. It says each once.
- On macOS the check runs every hour, as on Windows and Linux, instead of daily. An install made by an earlier version
  keeps the daily check until `agent-chat-bridge install` runs again.
- On Windows, the notice of a successful re-patch goes by itself, instead of waiting for a click.

### Fixed
- On macOS, the check, `inject` and `check-discord` look at the version Discord will open next. With an update
  pending, closing Discord made them patch the old version, which Discord then left for the new one, without the patch.
- On macOS, a new Discord version counts as started only once its own code runs, so it is never patched while macOS
  still checks it, which would make macOS reject it as damaged.
- A Discord patched by hand while the scheduled check runs is left alone, instead of being asked about and closed again.

## [0.4.4] - 2026-12-09

Tested with Discord 0.0.425 for macOS, stable web client build 689480.

### Changed
- When the scheduled check needs you (`check-discord` fails, the patch or an update fails, Discord doesn't quit, a
  release isn't signed, or the check itself fails), it says so in a dialog that stays until you close it, instead of a
  notification that is easy to miss, on macOS, Windows and Linux. Where the dialog can't show, as on a Linux without
  `zenity`, a notification says it instead. A successful re-patch is still a notification.

### Fixed
- With Discord 0.0.425, the chat box patch finds only the chat box again. Discord's new expression picker also
  matched its search, so `check-discord` failed, the scheduled check didn't offer to re-patch, and the plugins'
  buttons could miss the chat box.

### Security
- Dictation's worker installs filelock 4.3.2, which fixes the advisories published for 4.2.4, the version the model
  download locked its cache with.

## [0.4.3] - 2026-11-26

Tested with Discord 0.0.424 for macOS, stable web client build 681034.

### Fixed
- On macOS with Discord 0.0.424 or later, where `/Applications` holds only a launcher, `install`, `inject`,
  `check-discord` and the scheduled re-patch find the app it starts, in `~/Library/Application Support/discord`,
  instead of failing with `ENOENT` on `app.asar` or `build_info.json`. The scheduled check also runs when Discord
  updates there. They patch a new version only after Discord has started from it unpatched, as macOS calls a copy
  patched before its first start damaged and won't open it: until then `inject` says to restart Discord, and the
  check asks once Discord has restarted into it.

## [0.4.2] - 2026-11-26

Tested with Discord 0.0.423 for macOS, stable web client build 679544.

### Security
- The executable runs on Node 26.13.1, a security release that fixes, among others, TLS and HTTP flaws in the
  connection it updates through.

## [0.4.1] - 2026-11-19

Tested with Discord 0.0.422 for macOS, stable web client build 676376.

### Fixed
- On a Linux without `pgrep`, `install` and the scheduled check say to install it, instead of failing with Node's
  error.

## [0.4.0] - 2026-11-19

Tested with Discord 0.0.422 for macOS, stable web client build 676376.

### Added
- Each release has one executable per system, which needs neither git, pnpm nor Node: download yours and run
  `agent-chat-bridge install`, with `--dictation` on an Apple Silicon Mac for Dictation's engine and model, or ask
  Claude Code to (README, «Install»). Updates install only with a valid signature by the release key;
  `agent-chat-bridge uninstall` removes it all but your settings. An install from a clone keeps working, and is now
  the way to develop (README, «Develop»).
- The CLI's own commands: `inject`, `uninject`, `check-discord` and `repatch`, the same steps as the pnpm scripts,
  and `--version`. Its help lists them.

### Changed
- The Corrector no longer drops a correction that changes the message too much: it puts it in the chat box with a
  notice to review it, without sending it on Ctrl+Enter, and on a sent message it opens the edit box with the
  correction, saved only when you press Enter.
- The Corrector's default prompt also adds missing letters («stas» → «estás») and spells out chat abbreviations
  («k» → «qué», «xq» → «porque»).
- The Corrector's default prompt forbids adding punctuation that isn't in the message, opening «¿» and «¡» included.
- The `acb` CLI is now `agent-chat-bridge`, with the same commands, and its skill calls it by that name. Run
  `pnpm links` again, and remove the old `~/.local/bin/acb` link.

## [0.3.0] - 2026-11-16

Tested with Discord 0.0.422 for macOS, stable web client build 673869.

### Added
- Windows and Linux, experimental: the patch, the plugins but Dictation, the `acb` CLI and `pnpm repatch install`,
  with each system's paths, dialogs and scheduler. On Linux the patch and the CLI were checked with Discord 1.0.169;
  Windows is untested (README, «Requirements»). Dictation stays on Apple Silicon Macs.

## [0.2.3] - 2026-11-16

Tested with Discord 0.0.422 for macOS, stable web client build 673869.

### Added
- With `pnpm repatch install`, a dialog offers each new release once, with its notes, checked daily and at login; on
  a yes it installs it and reloads Discord. Only in a clone at a release tag with no local changes.
- The README installs in one command: clone at the latest release, build, patch and the dialogs.

### Changed
- `pnpm setup` is now `pnpm bootstrap`: `pnpm setup` ran pnpm's own command instead of the repo's.

### Fixed
- The install steps work on a fresh clone: they install the dependencies first, which pnpm wants before it runs any
  script, and then run `pnpm bootstrap`.

## [0.2.2] - 2026-11-16

Tested with Discord 0.0.422 for macOS, stable web client build 673869.

### Added
- `pnpm repatch install`: after a Discord update removes the patch, a dialog offers to re-patch it, once the new
  Discord passes `pnpm check-discord`. On a yes it quits Discord, patches it and reopens it, through a helper app
  that needs macOS's App Management permission.

## [0.2.1] - 2026-11-10

Tested with Discord 0.0.421 for macOS, stable web client build 668923.

### Fixed
- Discord no longer reloads over and over with «React not found in Discord» after its November 2026 update, whose
  module cache no longer marks modules as loaded, and the plugins' toasts show again with its new toast function.

## [0.2.0] - 2026-11-06

### Added
- Dictation: dictate into the chat box with a local Whisper model, with the microphone button or by holding Space as
  in Claude Code. The text appears phrase by phrase and is never sent. Its settings pick the model among the ones on
  disk, the words it should know, replacements for what it still mishears, and whether to drop the final period, the
  capital that opens each sentence and the opening `¿` and `¡` (dropped by default). It needs an Apple Silicon Mac
  with macOS 14 or later, uv and a downloaded model (README, «Install»): `pnpm setup` installs its engine only there
  and says why elsewhere, and without engine or model Dictation shows no button and its settings tab says what is missing.

### Changed
- The settings modal has one tab per plugin, and right-clicking a plugin's button opens it at that plugin's tab.
- `pnpm live` replaces `pnpm smoke` and `pnpm a11y`: the unit tests now cover all of `mod/` and the plugins on a fake
  Discord, and the live checks keep only the read-only CLI checks, with no debugging port or key presses.
  `pnpm check-discord` measures the contrast of what `mod/` colours in every Discord theme, without opening Discord.

### Fixed
- `acb watch` no longer fails inside Discord on a new-message event that carries no message.
- `acb read`, `edit`, `delete` and `send` no longer fail inside Discord before its session is up: until then no
  message counts as the user's. Autorespuesta says that the session isn't up yet instead of failing.

## [0.1.1] - 2026-11-04

### Fixed
- `acb --help` and each command's help show the usage as you type it, with a space after `acb`
  (`acb send <id> …`, not `acbsend<id> …`).

## [0.1.0] - 2026-11-04

### Added
- Corrector: fixes the spelling of the draft in the chat box and of your own sent messages, and drops any correction
  that changes words or removes parts of the message.
- Autorespuesta: drafts a reply in your tone to a message you pick, for you to review and send.
- The `acb` CLI and its Claude Code skill: drafts with a reply and attachments, the list of chats and unread
  messages, reading chats and listening for changes, and sending, editing, deleting and reacting, each only with your
  confirmation.
- A settings modal for each plugin: right-click its button in the chat box.
- `pnpm inject` and `pnpm uninject`, to patch Discord for macOS and to remove the patch.

