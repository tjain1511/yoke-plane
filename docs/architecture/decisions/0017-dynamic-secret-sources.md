# 0017 · Secret sources read for every turn, and an endpoint in the machine

**Status:** accepted · 2026-12-29 · builds on [0011](0011-envelope-encrypted-secret-store.md) · extended by [0042](0042-connections.md) · amended by [0057](0057-values-on-the-whole-machine.md)

**Context.** Sessions need credentials of the applications they work on: a value somebody typed in, a secret in Vault, short-lived keys of an AWS role. They are set up once and used by many sessions. The environment of a machine is fixed when the machine is made, and a machine that slept for a day would wake with keys that ended long ago. A turn can also run for longer than the keys it began with.

**Decision.**

1. **A source and a binding are two things.** A source says where values come from (`static`, `vault`, `aws_role`) and holds a reference to its credential. A binding says which sessions get them and as which variables, for the organization or one project, `always` or `optional`. Admins manage both. Members see bindings and choose the optional ones for their own sessions.
2. **Read for every turn.** The api reads the sources when a turn is due and sends the values in `turn.start`. Nothing is given to a machine when it is made, so waking needs no special case, and a binding made in the middle of a session counts from its next turn on the same machine.
3. **No transaction is open while a source answers.** The api plans in one transaction, reads for at most ten seconds, and builds the turn in another one that checks that the bindings are still the same. If not, it starts again.
4. **All or nothing.** A source that cannot be read, or lacks a field, fails the turn before the harness starts. The reason names the source and never repeats what the source sent.
5. **A reading is kept for ten seconds at most**, in memory, not past its own end, and only for the turn it was read for. This makes a turn that is sent twice cheap and limits what a busy program in the machine can cause at the source. The next turn always reads again.
6. **An endpoint in the machine** serves current values while the turn runs, on `127.0.0.1` with a random port and a token of that turn. The runtime keeps no value: it sends `credentials.request` over its channel, and the api checks that the turn runs on that machine and reads again. The same endpoint speaks the container credentials protocol of AWS SDKs.
7. **`aws_container` is a delivery of its own.** SDKs prefer keys in the environment to the endpoint. A binding that set both would stop working at the first expiry, so a binding sets either the keys or the endpoint.
8. **Session before project before organization** when several bindings name one variable. Two of the same rank are refused when they are made or chosen.
9. **Configuration and credential are replaced together**, so that a stored credential never goes to an address that was entered later. Some variables cannot be bound: those that change how programs start, and those that sign a harness in or redirect it, because an admin could otherwise collect the subscriptions of members.

**Alternatives.** _A setting_ in the settings model: settings are shown in history and must not lead to secrets, and a locked or capped value has no meaning here. _Reading in the worker_ before the turn: values would have to be stored for the api to send them. _Refreshing on a timer in the runtime:_ reads sources for turns that never need it, and the environment of a running process cannot be changed anyway. _A Vault agent or AWS profile in the machine:_ puts a long-lived credential there. _Workload identity instead of access keys_ for the base of an AWS role: better, and possible later as another credential of the same source; it needs an identity provider that AWS can reach.

**Consequences.**

- Whatever runs in the machine during a turn can read its values, from the environment or from the endpoint. The token keeps out other users and accidents, not the agent. Give sources the smallest rights that do the job.
- A turn waits for its sources, and does not run while one of them is down.
- Every read of a dynamic Vault path makes new credentials. They are not revoked when the turn ends, they end with their lease, so leases should be short.
- A token for Vault is not renewed. AppRole is the better choice.
- Values shorter than six characters are not masked in output, because that would blank out ordinary text.
- Verified with a real Vault 2.2.3 in development mode, and with a local stand-in for AWS STS. Real AWS has not been tried, nor how each real harness passes these variables to the commands it runs.
