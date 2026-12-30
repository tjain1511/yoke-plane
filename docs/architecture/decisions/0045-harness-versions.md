# 0045 · A harness version is an exact one or the latest

**Status:** accepted · 2026-12-30

**Context.** Each provider profile names the exact versions of the harnesses that a new machine installs. Every upgrade was manual work in every profile. The adapters are written against the versions that were tried, and a new release can change what they read.

**Decision.**

1. The stored version is either exact or `latest`. In the form that is a switch for each harness, **Always latest**, off by default. An empty field still means: do not install.
2. With `latest`, a new machine installs the newest release at that time: from npm for Claude Code and Codex, from Google's manifest for Antigravity, whose address and checksum are still checked. A machine keeps what it has, and its log names the version.
3. The supported versions are one list in `packages/contracts`, and a new profile starts with them. Tests hold the list equal to the other places that name a version.

**Alternatives.** _Always the latest for everyone:_ no upkeep, but a release that breaks an adapter breaks every new session. _Automatic, after a job has tested the release:_ the safest without upkeep, but the most to build, and a test without an account proves little for Claude Code and Codex.

**Consequences.** Releases taken with `latest` are not tested with the platform, and the form says so; nothing goes back by itself. Two machines of one profile may have different versions. A new profile installs all three harnesses unless a field is cleared, so its machines start later, and Antigravity needs an image with glibc. Saved profiles do not change.
