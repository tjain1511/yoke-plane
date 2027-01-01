# 0050 · Machines without messages, and conversations that start over

**Status:** accepted · 2027-01-01 · extends [0006](0006-controller-owns-clocks.md)

People want the terminal and the desktop of a paused session without asking the agent for anything, and an agent that forgets a conversation without losing its machine.

## Waking, starting and pausing

- **One route, never a silent loss.** `POST …/machine/wake` wakes a paused machine. Where none can be woken it answers `machine_gone`. Only `startNew` makes an empty one, and it never replaces a machine that can still be woken. The same button therefore cannot cost somebody their files.
- **The rules of a message, without the harness.** Who may send messages may wake. Machine hours count, and a new machine also needs a place and a provider profile that is enabled. No harness account is needed and its cost budget is not asked, because no turn runs. A paused machine of a disabled profile wakes, as it does for a message.
- **A job of its own.** `session.wake` takes the steps of `turn.dispatch` under the same lock, so a message and a wake at the same time wake the machine once. Its payload names the newest generation that it may replace, so repeating it makes at most one machine. A start that fails is not tried again: nobody's message waits, and the person sees it.
- **Waking is activity.** The idle clock starts again with the request, and once more when the runtime connects, because waiting for a machine is not idling. After that the usual rules hold: an open page or an unused terminal keeps nothing awake.
- **Pause now.** There was no manual pause, and waking by hand asks for its counterpart. It takes the transition of the idle clock. It is refused while anything runs, and where the provider cannot pause: there it would destroy the machine, which is what **End session** is for.

## Clearing a conversation

- **A new conversation of the harness, not a command sent to it.** The session forgets the ID of the harness's conversation, so the next turn starts a new one: Claude Code without `--resume`, Codex with a new thread, Antigravity with a new session. Nothing depends on a slash command of a CLI, and it works on a paused machine or without one.
- **A line, not a deletion.** `sessions.cleared_through_seq` says which messages the agent does not know. They stay in the history, in usage and in the audit log, and the page folds them. A later machine gets a restore context of what was said since.
- **Not during a turn.** The page offers to stop the agent first. There is no undo: the old conversation may still be a file on the machine, but the platform has let go of it.

## Deleting messages: not built

What a message says is not only in `messages`. It is in `events`, whose retention drops whole partitions, in attachments and artifacts, in the titles of sessions, and in the harness's own files. Usage and the audit log refer to turns that have to stay. Deleting single messages would either leave copies behind or rewrite records that are append-only, and a page that says "deleted" would not be telling the truth.

The clean version is to delete a whole session with everything that belongs to it, as retention is meant to do. It does not exist yet, and needs its own rules: who may do it, what usage keeps, and what the audit log says.
