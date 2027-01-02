# @yoke/harness-adapters

One adapter per harness, all behind `HarnessAdapter`. Adapters run inside `apps/runtime`.

## Vendor harnesses

Each turn starts the unmodified vendor CLI, speaks its protocol over stdio and ends it again. The next turn resumes the CLI's own session.

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| Command | `claude -p` with stream-json in and out | `codex app-server` (JSON-RPC) | `agy acp`, the Agent Client Protocol (JSON-RPC, [0034](../../docs/architecture/decisions/0034-antigravity-over-acp.md)) |
| Live approval | yes | yes | yes. The CLI ends its turn at a refusal, so the adapter tells the agent to go on |
| Interrupt | control message | `turn/interrupt` | `session/cancel` |
| Resume | `--resume` | `thread/resume` | `session/resume` |
| API key | `ANTHROPIC_API_KEY` | `OPENAI_API_KEY` | `GEMINI_API_KEY` |
| Stored subscription | `CLAUDE_CODE_OAUTH_TOKEN` | `YOKE_CODEX_AUTH_JSON`: the content of `~/.codex/auth.json` | `YOKE_AGY_TOKEN`: the content of `~/.gemini/antigravity-cli/antigravity-oauth-token-unified` |
| Sign-in by the product | no | no | `agy login --no-browser`, in `apps/sign-in` ([ADR 0032](../../docs/architecture/decisions/0032-harness-sign-in.md)) |
| Installed on machines by | npm | npm | download with a checksum, by the version in `packages/compute-adapters` |
| Built-in tools in rules | server `claude-code`: `Bash`, `Read`, `Edit`, `Write`, `NotebookEdit`, `WebFetch`, `WebSearch` | server `codex`: `shell`, `apply_patch`, `web_search` | server `antigravity`: `run_command`, `read_file`, `write_file`, `edit_file`, `read_url`, `execute_url` |

### Models

`models()` of an adapter lists what its CLI offers. `testedWith` is the version it was read from.

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| Source | the list the CLI gives over its control protocol | `model/list` of the app server, without hidden ones | `agy models`, which depends on the login, the names in the program, and Google's page ([0033](../../docs/architecture/decisions/0033-models-of-antigravity.md)) |
| Argument | `--model`, `--effort`, always with a model (`default` for none) | `model` of `thread/start` and `thread/resume`, `effort` of `turn/start` | only when chosen: `session/set_model` with the effort in the name (`gemini-helium-low`), after a look at the list of the login |
| Another model in a resumed conversation | works, the history stays | works, the history stays | works, the history stays |
| What the CLI remembers when nothing is said | the model, not the effort | both | neither |
| Unknown model | the turn fails | sent on, the vendor answers | the turn fails, and the error names the models of the login |
| What answered | in every answer | in the thread, and when it is rerouted | only in the CLI's own `transcript.jsonl` of the conversation, by step, sometimes a moment later than the step, with the effort: `gemini-helium-high` |

After an upgrade of a CLI, read its list again and change `models.ts`, its `testedWith` and `SUPPORTED_HARNESS_VERSIONS` (`packages/contracts/src/providers.ts`). A test compares the two versions.

### Permission modes

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| `auto` | `--permission-mode bypassPermissions`. As root, or if a rule holds something back: as `ask`, and the rules answer | `approvalPolicy: never`; if a rule holds something back, or with a connector that Codex connects to: as `ask` | the rules, as `permissions` in its settings |
| `ask` | `--permission-mode manual` and an `ask` rule for every tool | `approvalPolicy: untrusted` | the same, with what asks in the list `ask` |
| `plan` | `--permission-mode plan` and the same `ask` rules; the adapter answers | `approvalPolicy: untrusted` and the collaboration mode `plan`; the adapter answers | changes are denied, commands ask, and the adapter answers |

- **In `plan`** the adapter allows what only reads (`src/cli/reading.ts` for commands) and refuses the rest. Claude Code may write its own plan file, and the call is then shown as `Save plan` instead of `Write`, because it changes nothing in the project. The gateway decides about connector tools.
- **In no mode** a repository configures the harness ([0054](../../docs/architecture/decisions/0054-settings-of-a-repository.md)). The settings files of Claude Code and the files of Antigravity that name programs are away during a turn (`src/cli/set-aside.ts`), and Codex treats the project as untrusted. Codex would then skip every `AGENTS.md` too, so they are copied to `~/.codex/AGENTS.md`. Before you raise a version, run `repository-settings.live.test.ts` and `antigravity-repository.live.test.ts`, which need the real CLIs.
- **Codex** always runs with the sandbox `danger-full-access`; its read-only sandbox does not start in the containers. Its plan mode stays on in a resumed thread, so the adapter turns it off.
- `--permission-prompt-tool stdio` is always given, for whatever still asks.

### Images

`capabilities().images` says whether an adapter takes them, `acceptsImages` of a model whether that one does. The runtime puts them into files that live as long as the turn. Tried without network with stand-ins for the vendors' servers (Claude Code 2.1.358, Codex 0.179.0, Antigravity 1.6.6) and small files.

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| How | `image` blocks with base64 in the user message, before the text | `localImage` items with the path in `turn/start`, after the text | `image` blocks with base64 in the prompt, before the text |
| What reached the server | the same bytes. One of 3000 × 2500 pixels was made smaller | the same bytes, as `input_image` | the same bytes (PNG, GIF, WebP). The CLI refuses a damaged file, and the turn fails |
| Without a text | works | works | not tried |
| Later turns | the image stays in the conversation | the same, also after the file is gone | not tried |
| A file that is not there | the turn fails, by the adapter | the CLI tells the model in a sentence, so the runtime makes sure before | the turn fails, by the adapter |

### Tokens, cost and limits

What the CLIs say, tried without network against stand-ins for their servers (Claude Code 2.1.358, Codex 0.179.0), and with Antigravity's recorded transcripts.

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| Tokens | `model_usage_since_last_result` of the result: this turn, by model. `modelUsage` and `total_cost_usd` count over the resumed conversation and are not used | `thread/tokenUsage/updated`: the growth of `total` during the turn. A resumed thread first repeats the old total, which is the starting point | `turnUsage` of `usage_update`, whose growth belongs to one answer, for the model that the record names. Those of subagents come from their records, without a number for thoughts |
| Cached input | apart from the input | a part of the input, taken off | apart from the input |
| Cost | `costUSD`, only with `costBasis: list` | not said | not said |
| Limits | `rate_limit_event`, from the headers of the answers, only with a subscription | `account/rateLimits/updated`, and one `account/rateLimits/read` after the turn has started, which has the plan. Nobody waits for it | `agy usage --json` beside the turn, only with a subscription. Nobody waits for it |
| A limit ended the turn | `usage_limit_reached`, or status 429 | `usageLimitExceeded` and similar | by the words of the error |

Outside of a turn, `readLimits` asks the vendor for the limits, with the stored login, in the control plane ([0029](../../docs/architecture/decisions/0029-live-limits.md)). `codex` has it. `antigravity` has `readLimitsWithCli` instead, which runs `agy usage --json` in the sign-in service:

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| What the CLI asks | `GET api.anthropic.com/api/oauth/usage` | `GET chatgpt.com/backend-api/wham/usage`, seen at a stand-in | `agy usage --json` asks Google. It needs the CLI, which the api does not have |
| With the login we store | 403, tried with a real one: a setup token lacks the scope `user:profile` | the access token in `auth.json`, for as long as it is valid. Not tried with a real one | |

Codex subagents can use another model without saying which, so their tokens have no model and no price. After an upgrade of a CLI, run the unit tests against new transcripts.

### What runs next to the agent

Subagents and commands in the background are activities ([0031](../../docs/architecture/decisions/0031-activities-next-to-the-agent.md)). `src/cli/running-activities.ts` keeps the turn, and with it the CLI, open until they are done. Recorded without network with stand-ins for the vendors' servers (Claude Code 2.1.358, Codex 0.179.0, Antigravity 1.6.6).

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| Subagent | `system/task_started` to `task_notification`; its messages have `agent_id` | `subAgentActivity`, then the events of its own thread | its own record: messages, calls, tokens and result. What it asks comes over the protocol |
| Background command | `task_started` with `is_backgrounded` | a command that still runs when its agent goes on or ends its turn | the record says that a command goes on |
| Output | the end of the file named in `backgroundOutputPath` | `outputDelta` | the end of its log |
| What an agent is and uses | `subagent_type`; the model of its messages; tokens of `task_progress` | the model of `subAgentActivity`; tokens of its thread | role, model and tokens of its record |
| Second answer | by itself, for each task of the main agent that ended without being stopped | none | by itself, when a subagent or a command ends |
| Stop one | `stop_task` | `thread/backgroundTerminals/terminate`; for a subagent `turn/interrupt` of its thread, and its commands with it | a command: its process group, on Linux; a subagent: `session/cancel` once its conversation was resumed |
| Message meanwhile | another `user` message | `turn/start` | another `session/prompt` |
| Another model or mode with it | `set_model`, `apply_flag_settings`, `set_permission_mode` | in `turn/start` | `session/set_model`; the platform answers by the new mode |
| Stop the main agent alone | `interrupt` that spares the rest | `turn/interrupt` | cannot |

- A subagent of Claude Code can be started again under its ID, when a command that it left running ends. The adapter waits for that.
- No message ends any of it. `background.live.test.ts` shows that with the real CLIs.
- Antigravity breaks a prompt off when its question is answered with no, so a hook before each tool decides first (`src/antigravity/plugins.ts`).
- `followUpMs` (3 s) is how long the adapter waits for an answer that does not come.
- Lists of tasks, plans and scheduled wake-ups are not reported to the platform.

Logins come from the turn's `secretEnv`. `src/credentials.ts` maps a stored account to its variable. The gateway is the MCP server `yoke` in every harness, so rules for its tools use the server name `yoke`.

- **Environment:** the CLI gets PATH, its own HOME (`<workdir>/.yoke/harness/<kind>`) and the turn's `secretEnv`, nothing else. The two `YOKE_…` logins, and `OPENAI_API_KEY`, become a file with mode 600 instead of a variable. It is removed when the turn ends.
- **Address of the gateway:** it carries the token of the turn, and the CLIs only read it from a configuration file (`yoke-mcp.json`, `.codex/config.toml`, `mcp_config.json`). That file has mode 600 and is removed when the turn ends. If the runtime is killed it stays until the next turn or the end of the machine; the token works only while its turn runs.
- **Time for an answer:** the gateway may wait for a person before it runs a tool, by default for an hour. Codex gives up after 300 seconds unless `tool_timeout_sec` says otherwise, and Antigravity after 180 unless `timeoutSeconds` does, so all three adapters (Claude Code with `MCP_TOOL_TIMEOUT`) set a week, the longest life of a machine by default.
- **Tools before the message:** Antigravity does not wait for the gateway, and its agent then has no connectors. The adapter sends the message once the CLI has written down the tools (`src/antigravity/connectors.ts`), or after 30 seconds.
- **Lifetime:** a CLI's whole process group ends with its turn, including background processes the agent started. The turn waits for those that the CLI reports.
- **Secrets:** every value in `secretEnv` is removed from events, and so is every longer string inside a JSON login. An adapter can name fields that only identify an account. Codex does so for `tokens.account_id`, which it keeps in its session files together with the user ID. Its tokens were not found in any file after a turn.
- **Refreshed logins:** if a CLI renews a file login during a turn, the new one is discarded with the file. For Antigravity that is harmless: Google does not end the older refresh token.
- **Antigravity's own updates** are off (`AGY_CLI_DISABLE_AUTO_UPDATE`), so a machine keeps the version it was made with. That is the one in its profile, or with **Always latest** the newest release at that time, which is not tested with these adapters. After trying a new version, raise it in `SUPPORTED_HARNESS_VERSIONS` (`packages/contracts/src/providers.ts`) too; new profiles start with it.
- **Codex commands** run without Codex's own sandbox. The session's machine is the boundary, and every command and change is checked against the rules.
- **`web_search` in Codex** cannot ask. It is on only with the rule `allow`.
- **Antigravity's `search_web`, `schedule` and subagents** have no permission of their own and cannot be denied. What subagents do is still checked. Denying `read_file` also blocks writing.

### Compacting

Each CLI shortens the conversation by itself when the context of its model is full, also in a resumed one and without a screen. `/compact` asks for it. `runCliTurn` knows the command and leaves out all that would go in front of it, and the adapter calls `io.compacted`, which reports `conversation.compacted`. Tried on 2027-01-02 with Claude Code 2.1.358, Codex 0.179.0 and Antigravity 1.6.6 and 1.6.7 with stand-ins for the models (`compaction.live.test.ts`), and on request also with real models (`harnesses.live.test.ts`).

| | `claude-code` | `codex` | `antigravity` |
| --- | --- | --- | --- |
| On request | the message `/compact …`, which has to come first in it | `thread/compact/start`. As a message it would go to the model | the message `/compact …`, which the CLI lists in `available_commands_update`. All other messages that begin with `/` stay words |
| Instructions | yes | no | yes |
| How it is told | `system/compact_boundary`, with the sizes | the item `contextCompaction`; the sizes are in `last.totalTokens` before and after | not in the protocol: the step `CHECKPOINT` of the CLI's own record |
| Summary | the message after the boundary | encrypted, so there is none | in the step |
| Afterwards | nothing more is said | nothing more is said | the agent answers the message, too |
| Its tokens | in the result | not in the totals of the thread, so the turn names none | in `turnUsage` |
| Without success | calls it a success: the reason is in `compact_error` or in the words of the result | the turn fails | an error of the model |

Without a conversation of the harness the turn fails at once, and the CLI is not started.

### Skills

`prepare` writes the skills of the turn into the HOME of the harness and removes those of the turn before (`src/cli/skills.ts`, decision 0041). An adapter only gives a `SkillFormat`:

| | Folder in the HOME | How the model opens one | To know |
| --- | --- | --- | --- |
| Claude Code | `.claude/skills` | the tool `Skill` | `$…` in the text is escaped, and `disableSkillShellExecution` stops commands in it |
| Codex | `.agents/skills` | a shell command such as `cat` | `omit_skill_descriptions = false`, or the model sees names only |
| Antigravity | `.gemini/config/skills` | the tool `read_file` | |

`skill.used` comes once for each skill in a turn. A call that only reads files of the turn's skills is allowed without a question; anything else about them follows the rules.

### Plugins

Decision 0047. `prepare` writes the plugins of the turn and removes those of the turn before (`src/cli/plugins.ts`). An adapter says in `capabilities().plugins` whether it has subagents and which hooks it can run.

| | Skills | Subagents | Hooks come from | MCP servers |
| --- | --- | --- | --- | --- |
| Claude Code | a folder for `--plugin-dir`, written by us, `plugin:skill` | in that folder | `hook_callback` control requests | `--mcp-config` |
| Codex | `.agents/skills/<plugin>.<skill>` | `.codex/agents/yoke-plugin-*.toml` | `hooks.json` and the relay, trusted by hash | `mcp_servers` |
| Antigravity | `.gemini/config/skills/<plugin>.<skill>` | `.gemini/config/agents/yoke-plugin-*.md` | `hooks.json` and the relay | MCP config |

`src/cli/hooks.ts` runs every hook and decides what its answer may do. A new event needs a line there and in the adapter. `hook.ran` comes for each run that said something or failed, and once in a turn for a quiet one. `command.used` comes when the message was a command.

### Tests

The unit tests replay transcripts in `src/testing/fixtures`, recorded from the real CLIs. The Antigravity ones used a local stand-in for the model. Its sign-in and its live limits are tested with `fake-agy-login.mjs`, which says what 1.6.6 says, and `google-stub.ts`; compare them with a new version before its number is raised. `src/testing/fake-cli.mjs` describes the format.

The `*.live.test.ts` files run the real CLIs. All but `harnesses.live.test.ts` have a stand-in for the model and need neither login nor network, so CI runs them (`vitest.clis.config.ts`). The same on a computer, in an image that needs about 3 GB of free disk in the Podman machine:

```sh
podman compose run --rm --build clis
podman compose run --rm clis vitest run --config vitest.clis.config.ts skills    # one file
```

`harnesses.live.test.ts` uses real models and the plans of the operator's logins, and never runs in CI:

```sh
podman compose --env-file .env.live -f compose.yaml -f deploy/compose/harness-live.yaml \
  run --rm --build harness-live
```

`.env.live` provides `YOKE_LIVE_BUDGET_USD` and `CLAUDE_CODE_OAUTH_TOKEN`. The other logins are read from the volume `yoke-plane_harness-home`, which `deploy/compose/harness-live.yaml` says how to fill. A harness without a login is skipped, and so is Antigravity below 5% of its weekly limit. Its tests with a stand-in model always run.

## Fake harness

`kind: 'fake'` has no model. The message text decides what the turn does, so every dashboard state can be reached offline. The same input always gives the same events, including IDs.

Write one directive per line. They run in order. Any other text, including an unknown `/command`, is echoed. The server `plugin_<plugin>_<server>` of `/tool` is an MCP server of a plugin. Consecutive plain lines form one echo.

| Line | Events and reply |
| --- | --- |
| plain text | Reply `Echo: <text>`, streamed as one `message.delta` per word |
| `/tool <server> <tool> <json-args>` | `tool.requested`, then what the tool rules say (below). Arguments default to `{}` |
| `/shell <command>` | Runs it where the turn works, as the tool `fake/shell`, which the tool rules decide about. Reply is what it printed, with `exit code <n>` when it failed |
| `/slow <seconds>` | One `message.delta` every 100 ms for that long |
| `/fail <message>` | `turn.failed` with that message; later lines do not run |
| `/remember <key>=<value>` | Stores the fact in the harness's own session file on the machine. Reply `Remembered <key>` |
| `/recall <key>` | Reply is the value, or `UNKNOWN` |
| `/restored` | Reply is the text of `restore` that came with this turn, or `nothing restored` |
| `/note` | Reply is what the platform told the agent with this message, or `no note`. Not as the first line: nothing is added to a message that begins with `/` |
| `/model` | Reply `Model: <id>, effort: <effort>`, each `default` when the turn names none |
| `/read <path>` | Reply is the text of the file, from where the turn works, or `no file <path>` |
| `/write <path> <text>` | Writes the file, with the text as its only line. Reply `Wrote <path>`. `$YOKE_OUTPUTS/report.md` is a file in the directory for outputs |
| `/git <arguments>` | Runs git where the turn works, with nothing of the environment. Arguments with spaces stand in `"…"`. Reply `Ran git …` or `git failed: …` |
| `/mode` | Reply `Mode: <permission mode>` |
| `/usage <input> <output>` | Sets the tokens that the turn reports when it ends |
| `/using <input> <output>` | The same, and says it at once with `usage.reported`. An interrupted turn has no final report |
| `/limits <percent> [<percent>]` | `limits.reported` for the plan `fake-plus`: 5 hours, and a week |
| `/agent <json>` | A subagent: `{"title", "do"?, "foreground"?, "fail"?}`. `do` is a list of what it does: a text it says, `{"wait": seconds}`, `{"server", "tool", "args"?, "seconds"?}`, `{"agent": …}` or `{"background": …}`. The harness answers again when it is done, unless it was in the `foreground` |
| `/background <json>` | A command: `{"command", "title"?, "seconds"?, "exit"?}`. Prints a line every 250 ms |
| `/compact [what to keep]` | As the whole message: `conversation.compacted` with `manual`, and no reply. It forgets nothing |
| `/autocompact` | `conversation.compacted` with `auto`. Reply `The context was full` |
| `/limit` | The 5-hour limit is reached: `limits.reported` with 100%, then `turn.failed` with `limit` |
| `/show <#rrggbb>` | Opens a window in that colour on the desktop of the machine, if one is on (ADR 0040) |
| `/skills` | Reply `Skills: <names>`, or `Skills: none` |
| `/context` | Reply is what the hooks of plugins said before this message, or `no context` |
| `/skill <name>` | `skill.used`, and the reply is the instructions of that skill, or `No skill <name>`. One of a plugin is `plugin:skill` |
| `/env <NAME>` | Reply `set` or `unset` for that name in the turn's `secretEnv`; never the value |
| `/fingerprint <NAME>` | First 8 hex digits of the SHA-256 of that variable, or `unset` |
| `/refresh <NAME>` | The same for the value that the turn's credential endpoint gives now, or `refused: <reason>` |

A stored subscription whose credential ends in `-live-42-7` answers `readLimits` with these percentages. Any other has no live limits.

A directive with invalid arguments ends the turn with `turn.failed` and `invalid directive: <line>`.

Each line's reply ends with `message.completed`, and `final` is true on the last one. `/agent` and `/background` only reply when they are the last line, so that several start together. The turn then ends with `turn.completed`. An interrupt ends any turn promptly with `turn.failed` and the error `interrupted`.

### Tools

| Effect | Events after `tool.requested` |
| --- | --- |
| `allow` | `tool.completed` with `ok: true` and text `<server>:<tool>:<json>` |
| `ask`, allowed | `approval.required`, a wait for the answer, then as `allow` |
| `ask`, denied | `approval.required`, then `tool.completed` with `ok: false` and error `declined by user` |
| `deny`, or no matching rule | `tool.completed` with `ok: false` and error `denied by policy` |

With connectors in the session, `/tool yoke <connector>__<tool> <json-args>` is a real MCP call to the gateway. `tool.completed` then carries the text of the result, or its error, for example when the gateway refuses the call. The turn's rules allow every tool of the server `yoke`, because the gateway decides and asks for approvals itself. Without connectors, `yoke` is a server like any other.

The turn's permission mode comes first: in `plan`, tools whose name does not begin with `read`, `list`, `get` or `search` are refused, except those of the server `yoke`. In `auto` and `ask` the rules decide, and the api makes them for the mode.

Three invented models, with and without efforts, are in `src/fake/models.ts`. Every turn reports 1000 tokens in and 200 out, and 4000 more from the cache when it continues a session. `fake-deep` also reports a cost, like Claude Code. The harness needs no account, but takes an API key or a stored subscription, so that both can be shown offline.

Tools that did not run are listed in `turn.completed.denied` as `<server>/<tool>`. In a rule, `*` matches any server or tool. The most specific rule wins, then the strictest.

### Sessions and restore

A turn without `harnessSessionId` starts a session and emits `session.started`. A turn with one continues it and does not emit that event.

Facts do not survive a new machine. When a turn carries `restore`, the harness reads `key=value` facts from `restore.text`, so `/recall` works after a replacement only if the fact is in that text.
