# uv follows the version installed on the development machine
- **Practice:** track the latest stable versions.
- **Value not at stake:** safety: uv only installs the worker's packages from `uv.lock`, by their hashes. The one known
  advisory for 0.13.9 (GHSA-vjvj-3m3f-fgmm, low; fixed in 0.13.10) needs an archive made for it, whose hash the lock
  wouldn't hold.
- **Why:** `required-version` in `dictation/worker/pyproject.toml` accepts one exact uv, the machine has one uv, and
  other projects on it require that same version: moving this one alone would break them, or this one. The uv pin of
  `scripts/build-executable.mjs` follows `required-version`. Move both when the machine's uv moves, or at once if an
  advisory reaches what uv does here.
- **Decided by:** the owner, 2026-11-23, for 0.13.8; applied the same way to 0.13.9 on 2026-12-17.
