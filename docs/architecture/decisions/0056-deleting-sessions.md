# 0056 · Deleting a session: the machine first, then what was said, and what stays for the accounts

**Status:** accepted · 2027-01-02 · follows [0050](0050-machines-without-messages.md), which asked for it

A session could only be ended or archived, and stayed for ever. People want to be rid of one, and of hundreds at once, and nothing that costs money may be left behind without anybody knowing.

## What happens

- **Gone at once.** One transaction moves the session to `deleting`, closes its streams and its access, writes the audit log and adds a job. From then on every read answers `404`, as if it had never existed. There is no undo and no time to think again after the question.
- **The machine before the content.** The job `session.delete` sends every machine of the session, whatever its state, the way that all others go: `vm.destroy`, repeated until the provider shows nothing. Only then is the content deleted, in one transaction, and the session is `deleted`. As long as a machine may cost something, the platform knows what it belongs to.
- **Each for itself.** Many are deleted with one request, and each session has a job of its own. A provider that fails keeps its own sessions waiting and no others. The reconciler adds a job that was lost, reports a machine that stays too long (`cleanup.stuck`), and **All sessions** says that deleted sessions may still have a machine.

## Who may

The owner of the session, and admins. `session.delete` is for the caller's own, `session.delete_all` for those of others. It is the only change that admins may make to the session of somebody else: they answer for what machines cost, and for an owner who has left. Both are scopes of their own for API tokens, so that a token that may end sessions cannot delete them. There is no tool for it on the MCP endpoint, because an agent should not do by itself what cannot be undone.

## What stays

Rows of `sessions`, `session_vms` and `turns` stay as a skeleton: IDs, owner, project, harness, model, states and times. The title, settings, errors, the ID of the harness's conversation, ports and directories are emptied.

| Stays | Why |
| --- | --- |
| Machine time, tokens and cost | What was used was used. Budgets, invoices and reports would change after the fact |
| The skeleton | Usage counts turns through it. A provider that lists an old machine late is answered by its key, and the orphan is destroyed |
| The audit log | `session.delete` says who did it, `session.deleted` when it was done. It never had messages or titles |
| Deliveries of webhooks, without the excerpt | One that comes again is not taken for a new one |
| Deliveries of `session.*` and `machine.status` events | They say nothing of the content, and are forgotten after 30 days like all |

Everything else goes: messages, events, images, artifacts, approvals, activities, repositories and what was asked of them, access, tokens, and the choice of connectors, skills, plugins and secrets. Answers that are kept to repeat a request lose the title and the repositories. A test reads the foreign keys of the database and fails when a table is in neither list.

Rejected: deleting the skeleton too. Usage would need a copy of each of its facts, and a copy with the same IDs is the same as the row.

## What it does not reach

- Backups of the database keep what was deleted until they expire.
- What was sent elsewhere stays there: events that a subscriber received, commits, pull requests, and what the vendor of a harness keeps.
- Logs of the services name the ID of the session.
