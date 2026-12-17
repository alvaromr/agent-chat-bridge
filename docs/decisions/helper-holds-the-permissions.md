# On macOS, one helper app holds the permissions, for a script anyone with the user's rights can change
- **Practice:** least privilege: a permission reaches only the code it was granted for.
- **Decision:** macOS 27 denies Discord's folder to other developers' programs, and lets the user allow only one with
  a bundle ID (macOS 27 release notes, 178668601 and 184660124). The helper app «Reparchear Discord
  (agent-chat-bridge)» has one, so there it does every step that touches the folder (`handOver` in
  `scripts/os/darwin.mjs`), with two permissions the user turns on: Discord's data, and App Management. The app is the
  same build for every release, as macOS ties the permissions to the build, and what it runs is a script beside it, in
  agent-chat-bridge's folder, which any program of the user's can change and so use the app's permissions.
- **Value not at stake:** safety, while Discord is patched. The patch Discord loads is in that same folder, so whoever
  can change the script can already change the patch, which runs inside Discord with the session. After an uninstall
  there is no patch to change, so `uninstall` deletes the app and tells the user to remove it from both lists.
- **Why:** nothing else works without going around the protection, which is ruled out. A signed app that carried its
  code would lose the permissions with each release, unless signed with an Apple Developer ID, which the project
  doesn't have (`distribution-signed-executable.md`).
- **Decided by:** the owner, 2026-12-17: the helper app does what touches the folder. Revisit if the releases ever get
  a Developer ID signature.
