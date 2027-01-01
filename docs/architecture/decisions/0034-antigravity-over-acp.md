# 0034 · Antigravity runs over the Agent Client Protocol

**Status:** accepted · 2026-12-30 · extends [0022](0022-auto-by-default.md), [0028](0028-images-in-postgresql.md), [0031](0031-activities-next-to-the-agent.md) and [0033](0033-models-of-antigravity.md) · how an action is refused is changed by [0051](0051-background-work.md)

**Context.** The adapter used the print mode of Antigravity's CLI (`agy -p`). It takes no images and cannot ask, so `ask` was a refusal, and of subagents and background commands it said little or nothing. The CLI has a second interface, `agy acp`: JSON-RPC over stdio, one process for as many turns as wanted. What was found out with the unmodified CLI 1.6.6, without network and with a stand-in for the model:

- **It has what print mode lacks:** images in the prompt (PNG, GIF and WebP reached the model as the same bytes), a request for each action that needs permission, the tokens of a turn, and the models of the login when a session opens.
- **A refusal ends its turn.** After a request is declined the CLI stops without an answer. The refusal is in the history, so another prompt goes on from there. A rule that denies in the settings does not end the turn.
- **Connector calls end after 180 seconds**, unless `timeoutSeconds` in `mcp_config.json` says otherwise. The gateway may wait much longer for a person. A server that is named over the protocol cannot have that limit.
- **The CLI does not wait for the servers in that file.** With 0.1 s for each answer of the server, the first message came before its tools, and the agent said that it has none. The CLI writes the tools of a server to `.gemini/antigravity-cli/mcp/<name>` once it knows them, also when there are none. For servers named over the protocol it waits, but only about five seconds.
- **A message that starts with `/` is a command of the CLI**, also after a space. A zero-width space in front prevents it.
- **A repository can bring hooks** (`.agents/hooks.json`) that run commands at each step, and nobody is asked. No setting turns them off, but a hook of the same name in HOME that is not enabled does.
- **An error of the model arrives as text** (`⚠ agent executor error: …`) in a turn that ended well.
- **Subagents** are in the protocol only when they ask. The CLI's own records, which [0033](0033-models-of-antigravity.md) already reads for the model, have all that they say, call and use. One subagent cannot be stopped: a cancel with its ID does nothing (it can, once its conversation was resumed: [0051](0051-background-work.md)).
- **Commands in the background** end their turn's prompt late or not at all, and there is no request to stop one. Each is a child of the CLI and leads its own process group.
- **Limits** are not in the protocol. `agy usage --json` prints them for a stored login and uses nothing of the plan.

**Decision.**

1. The adapter speaks ACP, one process for each turn as for Codex. Print mode is gone: two ways to run one harness would be tested half as well.
2. Tool rules become the lists `allow`, `ask` and `deny` of the CLI's settings, and the platform answers what it asks. After a refusal the adapter sends one sentence that tells the agent to go on. In `plan` commands ask, and the adapter allows those that only read.
3. Connectors stay in `mcp_config.json`, with the limit of a week, and the file is removed after the turn as before. The message waits until the CLI has written down the tools, for at most 30 seconds; what an earlier turn left there is removed first. The CLI reads its own files about a tool, and the long results that it saves to files, as if they were files of the project. Those reads are allowed without a question, unless a rule denies `read_file`, and the page shows what is in a saved result.
4. Outside of `auto` without exceptions, hooks of a repository are turned off by name.
5. The CLI's records are read twice a second for subagents, background commands and the model. A turn also works without them.
6. A background command is stopped by ending its process group, found through `/proc`. Where that cannot be told for certain, there is no button.
7. The limits are asked for once in each turn with a stored login, beside it. Nobody waits for them.

**Alternatives.** _Print mode with `agy acp` only for images or approvals:_ a session would change its interface between turns. _Connectors over the protocol,_ which needs no file: calls would end after three minutes, and a slow gateway would still be missed. _Leaving hooks on,_ with a note: a repository could then do unasked what its agent has to ask for.

**Consequences.** Antigravity does what the other two do, except that a single subagent cannot be stopped. The records are not a documented interface: when a version changes them, subagents, background commands and the name of the model disappear, turns with connectors start 30 seconds late, and the rest works. Hooks are read from the directory of the turn when it starts; those that come with a plugin of the person are not touched. Opening the limits between turns runs the same command in the sign-in service ([0029](0029-live-limits.md)). Before the version is raised, record the fixtures again.
