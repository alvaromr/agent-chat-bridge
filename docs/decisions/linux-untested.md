# Linux is supported, partly untested
- **Practice:** every claim verified, by running it, before it is presented as working; `pnpm live`,
  `pnpm check-discord` and a real patch for each supported system.
- **Value not at stake:** correctness on macOS and Windows, which stay verified. On Linux the code is covered by unit
  tests on a faked system (`test/os.test.mjs`, `test/platform.test.mjs`, `test/socket-pipe.test.mjs`) with 100 %
  coverage. What a real run checked, and what not:
  - Linux, checked on 2026-11-16 in a throwaway Debian container (x64, under emulation) with the `.deb` of Discord
    1.0.169, not logged in: Discord installs itself into `~/.config/discord/app-<version>`, which the user can write;
    `pnpm inject` and `pnpm uninject` there; the patched Discord loading `mod/`; the CLI's socket in
    `~/.config/agent-chat-bridge/`, user-only; the CLI reaching Discord through it; quitting Discord with the Linux
    module; the cache that `pnpm check-discord` reads; the module's zenity question opening, with accents, in a
    session without a locale, which first failed and is why it sets `LC_ALL` (Debian 12, zenity 3.44). Not checked:
    opening Discord with the module (inconclusive in a container without Chromium's sandbox), the answers to the
    question, the warning dialog and the notices (no window manager or notification daemon), the systemd units, and
    anything that needs a logged-in Discord, such as `pnpm live`.
  - Linux, also on CI's `ubuntu-latest` on every push (`.github/workflows/ci.yml`): the unit suite, the CLI through the
    socket file and `pgrep`.
  The README calls Linux experimental and says what was checked, so no one takes the rest for verified.
- **Windows is tested:** a user installed the release's executable on 64-bit Windows and used it, everything but
  Dictation, which runs only on Apple Silicon Macs; the owner counted that as Windows tested on 2026-12-16. The report
  found three failures, each now caught or documented: an install run from Claude's desktop app wrote the app's
  folder into that packaged app's private copy, so Discord couldn't load the patch (`redirected` in
  `scripts/os/win32.mjs`); Claude Code missing or logged out showed only when a plugin was used (`claudeReady` in
  `scripts/install.mjs`); and Claude Code's installer refuses a 32-bit PowerShell, which a terminal can open on 64-bit
  Windows (README, «Requirements»). A later run on that machine found a fourth: its company antivirus blocks
  `schtasks.exe` («Acceso denegado»), so the hourly check is never created there, and `install` now says what that
  costs (`notScheduled` in `scripts/repatch.mjs`). So the scheduled task's real runs on Windows remain unobserved. CI also runs on `windows-latest` on every push, without Discord: the unit suite,
  the CLI through the named pipe, `tasklist`, the scheduled task created and deleted with `schtasks`, its PowerShell
  script parsed, and the notice's PowerShell.
- **Why:** the owner has no Linux machine to run it on, and wanted the project usable there by the people it is shared
  with. What differs per system is kept in `scripts/os/`, `mod/src/platform.mts` and `plugins/shared/run.ts`
  (AGENTS.md, «Systems»), so a fix found by a user on Linux stays in one place.
- **Decided by:** the owner, 2026-11-16; Windows moved to tested on 2026-12-16. Revisit when someone runs it on a
  desktop Linux: what works moves to «checked», and what fails gets a regression test.
