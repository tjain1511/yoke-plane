# 0031 · Subagents and background commands are activities, and keep their turn open

**Status:** accepted · 2026-12-30 · asked for by the owner · builds on [0005](0005-in-vm-runtime-dials-out.md), [0006](0006-controller-owns-clocks.md), [0010](0010-sse-for-browser-streams.md) · two points changed by [0051](0051-background-work.md), marked below

**Context.** An agent starts other agents and leaves commands running. The chat showed at most the call that started them, and our Claude Code adapter killed them about five seconds after the first answer, because it took that answer for the end of the turn. People want to know at any moment what runs, what it does and how it ended, also after a reload.

A CLI process belongs to one turn. The secrets, the gateway token, the approvals, the tokens used and Stop all belong to that turn too.

**What the harnesses report.** Recorded on 2026-12-30 from the unmodified CLIs in a container without network, with stand-ins that play the model. No real model was involved.

| | Claude Code 2.1.358 | Codex 0.179.0 | Antigravity 1.6.6 |
| --- | --- | --- | --- |
| Subagent starts | `task_started`, with its title and task | `subAgentActivity`, with a name; not its task | the finished step that started it, with role and task |
| What it does | its calls, texts and questions, each with its `agent_id` | the same, from the thread of the subagent | nothing |
| How it ends | `task_notification`: completed, failed or stopped, with a summary | the end of its thread's turn | nothing |
| Background command | `task_started` with `is_backgrounded` | not said; the command is still running when the agent goes on | not said; looks like any call that takes long |
| Its output | in a file that the call names | as it is printed | nothing |
| Its end | exit code in the summary | exit code | nothing |
| After the agent answered | runs on; the CLI answers again by itself when a task ends | runs on; no second answer | the CLI does not answer before subagents and ordinary commands are done; it ends daemons with the turn |
| Stop one of them | `stop_task` | `thread/backgroundTerminals/terminate`, `turn/interrupt` of the subagent's thread | not possible |
| Plans, lists of tasks | tools not enabled by us | `turn/plan/updated` exists | the tool `update_steps` exists |
| Wake-ups | tool not enabled by us | not found | the tool `schedule` exists, and nothing is reported |

**Decision.**

- **One word: activity.** `subagent`, `background_command` or `other`. A background agent is a subagent that nobody waits for; no harness tells the two apart in a way that stays true while it runs. An activity has a title, the call and the activity that started it, a status, an ending and times. `reports: start_only` marks one of which only the start is known, and the page says so instead of guessing. Plans and wake-ups are not shown, because we have not seen them reported.
- **Work in the background keeps its turn open.** The adapter reports the answer when it is there (`message.completed` with `final`, possibly several in one turn) and `agent.state: waiting`, and the turn ends when nothing runs any more. So secrets, approvals, Stop, the tokens used and "working" in the list of sessions stay right without a rule of their own.
- *Until [0051](0051-background-work.md), which lets every message into the turn and ends nothing for it:* **The next message does not wait for a server.** Once a message is queued, the api sends `turn.finish`. The runtime ends the turn as soon as only commands are left, and waits for subagents. The page says so before.
- *Until [0051](0051-background-work.md), which has no such limit:* **Commands alone cannot hold a machine awake for ever.** After the idle time of the session (`turn.start.backgroundSeconds`) the turn ends and they with it.
- **Each ending is true.** `finished`, `stopped_by_user`, `stopped_by_agent`, `interrupted`, `next_message`, `time_limit`, `turn_ended`, `machine_ended`. Whatever still runs when a turn or its machine ends is ended in the same transaction, before the event of the turn. A paused machine has no turn, so nothing runs in it.
- **A table and events.** `session_activities` holds what each activity is now, changed only through `packages/domain` in the transaction that stores the event. `activity.updated` carries the whole of it, so a page never has to add up changes. The snapshot has all that run and the last 30 that ended, because their start may be older than the events it carries. What a subagent says and does are the usual events with an `activityId`.
- **Output is a window.** Commands report the last 4000 characters, at first every two seconds and later up to every 15. Folding keeps only the newest.
- **Stopping one** is a request to the api, which marks it `stopping` and tells the runtime. It has ended when the harness says so. There is no button where a harness cannot do it.

**Alternatives.** *Keep the CLI alive between turns*: the next message would not end a server, but the process would keep the secrets of a turn that is over, questions would belong to no turn, and tokens to no one. *Work out the state from the journal on every load*: the journal of a long session is large, and stops and the end of a machine need the running ones quickly. *Read the transcript file of Antigravity's subagents*: it would tell more, but the format is undocumented; left for later.

**Consequences.** A turn can take as long as its work, and one turn can have several answers. An older runtime sends no activities and is sent neither `turn.finish` nor `activity.stop`; it ends background work with the answer as before. A server that somebody wants to keep has to be started in the terminal of the session, not by the agent. After an upgrade of a CLI the recordings in `packages/harness-adapters/src/testing/fixtures` have to be made again.
