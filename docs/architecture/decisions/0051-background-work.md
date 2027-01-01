# 0051 · Background work is shown, read and controlled from outside of its agent

**Status:** accepted · 2027-01-01 · asked for by the owner · builds on [0031](0031-activities-next-to-the-agent.md), [0034](0034-antigravity-over-acp.md), [0037](0037-workspace-viewers.md) · corrects 0034 in one point and 0031 in two

**Context.** People want to see every subagent and every command that runs, read what it writes, stop it, talk to the main agent meanwhile, and go on themselves where a subagent is. [0031](0031-activities-next-to-the-agent.md) has the chat lines for it, with the last 4000 characters of an output, and ends commands when the next message comes. The owner's rule is that a new message never stops what runs.

**What the harnesses offer.** Found out on 2027-01-01 with the unmodified CLIs in containers without network, with stand-ins that play the model. No real model and no account were involved. What real models did is below.

| | Claude Code 2.1.358 | Codex 0.179.0 | Antigravity 1.6.6 |
| --- | --- | --- | --- |
| Which agent, what it used | `subagent_type`; tokens in `task_progress`; the model in its messages | model of the subagent; tokens of its thread | role, model and tokens in the CLI's own records |
| Stop one agent | `stop_task`; the main agent goes on by itself | `turn/interrupt` on its thread | `session/resume` with the ID of its conversation, then `session/cancel`. The main agent hears of it when it is next spoken to |
| Stop one command | `stop_task` | `thread/backgroundTerminals/terminate` | its process group |
| Type into a command | no | no; only the model has a tool for it | no |
| Read an output | the file that the call names | deltas as they come; nothing to ask for later | its log file |
| Interrupt the main agent alone | yes, if the client says at the start that it can stop single tasks, or asks to spare them | yes, always | no: everything ends |
| Message while only background work runs | read at once | `turn/start`, read at once | `session/prompt`, read at once |
| Message while the main agent works | after the running tool call. `background_tasks` with the ID of that call lets the agent go on without a command or a subagent that it waits for, so that the message is read at once. Priority `now` does that too, but also breaks off what the model writes and every question that is open | `turn/steer`. It breaks off a wait for a command, in each of the three ways a model can wait, and asks the model again with the message. The command goes on in the background | a second `session/prompt`, read after the running tool call |
| Talk to a subagent | refused | refused for the subagent itself; a fork of its thread can be talked to, without the main agent knowing | yes, once its conversation is resumed; when it is idle the main agent is told and goes on |

What a client can send to Claude Code is described by its vendor through the SDK and not as a format, the app server of Codex is labelled experimental, and the records of Antigravity are not documented. Each is tied to the supported version of the CLI, and its tests run that version.

**Decision.**

- **One process for each turn stays.** All that a person needs while background work runs is possible inside of the turn that the work keeps open ([0031](0031-activities-next-to-the-agent.md)): all three CLIs take another message in the same process. A process for each session was weighed again:

  | | One for each turn, open as long as its work | One for each session |
  | --- | --- | --- |
  | Message during background work | joins the open turn | the same |
  | Secrets | end with the turn | stay in the environment of a process that nothing runs in, and cannot be taken back or exchanged without a restart |
  | Skills, plugins, connectors, model | written and read at the start of a turn | every change needs a restart, or a different way in each CLI |
  | Idle clock | a turn that is open is the reason to stay awake | needs a second rule for work outside of a turn |
  | Pause and crash | resumes with the next turn, the only way there is | needs the same way, and one more for a process that is gone |
  | Gain | | the start of the CLI, some seconds for a message |

  What would change this is a harness that loses its background work with a new message. None does.
- **No message waits for background work, and none ends it.** While the main agent has nothing to do and something runs next to it, a message goes into the open turn at once (`turn.message`, then `message.taken`) and its own turn becomes `joined`. This holds for every message: also with images, in another model, effort or permission mode, and while a subagent waits for an approval. `turn.finish` and the limit for commands are gone. `next_message` is an ending of older turns only.
- **While the main agent works, a message waits for the agent, and for nothing else.** A person can say **Send now**; then the agent reads it after its step. A command or a subagent that Claude Code or Codex waits for does not hold it up: it goes on in the background, and is then in the list. Any other tool, and every tool of Antigravity, is done first. Whether the agent then answers at once is up to the model: a small one of Codex had the message and chose to wait again. Codex offers nothing to change that but `turn/interrupt`, which gives up the first request, so **Send now** does not use it. Not with another model, effort or mode: the work at hand would change in the middle. That one goes in as soon as the agent has answered. The answer to a question of the agent goes in by itself like that (`sendNow` of a message): an agent can ask and then wait, with its work open, and the answer would wait for the agent.
- **Another choice without another process.** Checked with the real CLIs while a command ran on:

  | | Claude Code | Codex | Antigravity |
  | --- | --- | --- | --- |
  | Model and effort | `set_model`, `apply_flag_settings` | `turn/start` takes them | `session/set_model` |
  | Permission mode | `set_permission_mode`, and the settings of the mode with `apply_flag_settings` | `approvalPolicy` of `turn/start` | its permissions are read once, so it asks about all that any mode could hold back, and the platform answers |

- **Antigravity is refused by a hook.** When the answer to its own question is no, this CLI breaks the prompt off, and cancels a subagent that asked. A refusal by the hook before a tool is a tool that failed, and the agent goes on. So that hook is always there and decides first. The CLI's question stays as the second gate, also for a hook that breaks.
- **Only a person ends background work, or the end of the machine.** Stop beside the message stops the main agent alone. With Antigravity that is not possible; the page says before that everything ends. **Stop all** is in the list. A command that the main agent waits for is its own work and ends with it; Codex would leave it running, so the platform ends it. When the main agent fails, the rest goes on, and the turn says so at its end. An open turn is work, so the idle clock does not run; the longest life of the machine still does. When the machine ends while only background work runs, the turn did not fail and its message was not lost: it ends as `turn.interrupted` with `backgroundOnly`, whatever ended the machine, and the page says what ended and does not ask for the message again.
- **Claude Code has a limit for commands in the background**, and it is not ours: 30 minutes, or up to two hours when the agent asks for more. It ends the command, tells the agent, and the agent can start it again. The page says "Ended at the time limit".
- **The list has what runs now and nothing else.** Background in the panel and the line above the composer count subagents, commands and processes that run at this moment. Both are gone when nothing does. What has ended is in the conversation, with its result or its output. A step that an agent waits for and the helpers of a harness are processes too, and are left out: they hang on a harness that runs.
- **A subagent of Antigravity that waits for its own command is not done.** The CLI ends the prompt of the main agent all the same, and wakes the subagent when the command ends. So the subagent stays in the list as long as that runs. When a person stops the command or the subagent, the CLI tells nobody, and the platform ends both. Both then count as stopped: what such a subagent said last is that it waits, and not a result.
- **What stays as the process was started** until the background work ends: the skills, plugins and connectors of the session, the hooks of the repository, and web search of Codex.
- **Files while a command runs.** The workspace and the state of the repositories are reported each time the agent has answered, and people can commit and push while only commands run.
- **Secrets that a command was started with** stay in that command as long as it runs, and with that no longer than its turn. What gets away from its harness, such as a server that made itself a daemon, keeps them in its environment. That is why it is now shown and can be ended.
- **More facts, all optional.** An activity has the kind of its agent, its model, its tokens and its directory where the harness says so. `activity.progress` changes them, at most every five seconds, and folding keeps the newest. A page that does not know it goes on without.
- **The whole output is asked for, not sent.** The stream keeps its window of 4000 characters. A page that shows an output asks the machine for its end, up to 1 MiB, over the way of questions that [0037](0037-workspace-viewers.md) made. The runtime reads somewhat more than it returns, so that a secret at the cut is whole when it is looked for. Once the turn is over, the last window is what remains, also for a question that arrives in the moment in which the turn ends.
- **The machine says for itself what runs.** Every harness gets a variable in its environment, and what it starts inherits it. The runtime lists the process groups with it, without the harness, with their age, processor time, memory and ports. The api marks those that an activity stands for, by their command and the time of their start. A process is named by its number and its start, so that a number that was given again ends nothing else. Ending one is for the owner of the session and is in the audit log.
- **Looking does not keep a machine awake.** An open page asks for processes and outputs again and again, so neither counts as use of the session.
- **Who may read.** Whoever may read the session: a command and its output are in the conversation already. Files stay with the owner.
- **No field to type into a command.** No harness lets a client do it. The page offers a terminal in the directory of the command instead.

**Alternatives.** *Stream all output as events*: a noisy build would fill the journal, and every page would carry it. *Find leftovers by their parent*: a process that outlives its shell has the init process as its parent. *A list of processes from a shell of the harness*: differs for each, and says nothing about what it forgot.

**Consequences.** A server that an agent started keeps its turn open and its machine awake until somebody stops it or the machine reaches its longest life, which costs money. `turn.completed`, and with it an automation that waits for it, comes only then. A machine with a runtime of before this has the old behaviour until it is replaced. The version of the questions to a machine is 2; an older machine says that it is too old for these and answers the others as before. A program that clears its environment is not in the list. The list exists on Linux, which every machine runs.
