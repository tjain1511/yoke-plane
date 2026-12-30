# 0007 · Continuity by replaying retained messages

**Status:** accepted · 2026-12-29

**Context.** After a VM expires the next message must continue the conversation on a fresh VM with nothing restored from the old one. Measured with all three harnesses: none can resume a session whose files are gone, and replaying retained messages as text works in all three.

**Decision.** Messages are stored in PostgreSQL as the durable record. When a turn starts on a new machine generation the worker builds a restore context: newest messages first within a character budget from settings, an explicit count of omitted messages, and a pinned-summary slot. The harness starts a new internal session; the platform's session ID is unchanged and the harness's ID is stored per generation.

**Alternatives.** Copy harness session files between VMs: violates the rule that nothing from the old machine returns, and ties the product to each harness's private format. Keep a snapshot of the VM: explicitly excluded by the product rules after expiry.

**Consequences.** Works with any harness that accepts text. Tool results and file changes from the old VM are not part of the restored context; users must push or export work before expiry, and the UI says so. Long conversations need the summary step to keep early facts; [0019](0019-extractive-restore-summary.md) decides how it is made.
