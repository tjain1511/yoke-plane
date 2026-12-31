# 0005 · An in-VM runtime that dials out, instead of provider exec

**Status:** accepted · 2026-12-29

**Context.** A harness can be driven by calling each provider's "run a command" API. Trying that on all three showed its limits: Railway's exec stops waiting after about 60 seconds, Daytona's holds an HTTP request that times out at 300 seconds, EC2 needs SSH. None can carry a live approval or interrupt, and each needs different handling for long output.

**Decision.** A small runtime process runs in every session VM. It opens one outbound WebSocket to the control plane, authenticated by a short-lived token bound to that machine generation and replaced at every connection, and drives the harness locally. Compute adapters shrink to create, bootstrap, pause, resume, destroy and list. Delivery from worker to runtime goes through PostgreSQL notifications so any api instance can hold the socket.

**Alternatives.** Keep provider exec: three transports with different limits and no live control. Inbound connections to VMs: needs routable VMs and per-provider networking; fails on private networks. Polling from the VM: simpler, but adds latency to streaming and approvals.

**Consequences.** One protocol for streaming, approvals, interrupts, heartbeats and per-turn secrets on every provider. VMs need only outbound access. The runtime must ship in the boot image and be version-compatible with the control plane; the hello frame carries its version. A provider that cannot start a process at boot cannot be supported.

**Amended 2026-12-31: the first token is derived, not random.** It existed only in the memory of the worker that made it, so a boot that this worker did not finish could not be continued, and people waited for the boot timeout at every upgrade that met one. It now follows from its ID and `YOKE_SECRETS_KEK` (HKDF), and the start is a job of its own; see [Session lifecycle](../session-lifecycle.md). The database still has only its hash: with the database alone nobody can make the token, and who has the key can read the stored credentials anyway. The alternative, a new random token for each try, would replace a runtime that is about to connect or has just connected. The tokens given out at each connection stay random.
