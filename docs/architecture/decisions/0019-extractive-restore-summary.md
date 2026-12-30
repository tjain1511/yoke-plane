# 0019 · The restore summary is an extract, not written by a model

**Status:** accepted · 2026-12-29 · builds on [0007](0007-history-replay.md), [0008](0008-harness-auth-modes.md)

**Context.** A conversation longer than the restore budget lost its oldest messages when it moved to a new machine; the agent only learned how many. 0007 left a slot for a summary. The product has no model API key: a model is reached only through the harness of a session, signed in with its owner's account.

**Decision.** Pure functions in `packages/domain/src/restore.ts` make the summary when `turn.start` is built. It holds the start of the first request, the first line of each later omitted request, and the names of the tools their turns used. It has a limit of its own, `restore.summaryChars`, inside `restore.budgetChars`. It goes before the newest messages, under a heading that says that answers and results are missing. Nothing is stored: messages and events are never changed, so the same extract can be made again, and it covers exactly the messages that were omitted.

**Alternatives.** _A turn in which the session's harness writes the summary._ It would read better and could keep decisions and results. It does not fit the turn model:

- A turn is a user's message with an answer. An internal one would need its own trigger and input, and exceptions in the timeline, the public API, outbound `turn.completed` events, usage and the idle clock.
- One turn runs at a time, so the next message of the user would wait for it. It could also ask for approvals or use tools.
- It would use a person's subscription without anybody asking for it. Whether a plan may be used unattended depends on the vendor's terms (0008).
- It must run before the machine is lost. Machines that fail or go silent give no warning, so an extract would still be needed as the fallback.

_Storing the extract in a table:_ a copy that can be out of date, for something made in milliseconds once for each replaced machine. _A model API:_ a new dependency and a key that the product does not have.

**Consequences.** It works for every harness, offline, at no cost, and after a crash. It is no understanding of the conversation: a fact in a later line of a request, or only in an answer, is lost once its message is omitted. Whether real models make good use of it has not been measured. If a written summary becomes necessary and permitted, it can take the place of the extract in `buildRestoreContext`.
