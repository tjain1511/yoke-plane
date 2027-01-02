# 0047 · Plugins are copied, shown, agreed to, and run by the platform's own hook runner

**Status:** accepted · 2026-12-31 · asked for by the owner · supersedes the part "Plugins" of [0041](0041-skills.md) · builds on [0012](0012-connector-gateway.md), [0005](0005-in-vm-runtime-dials-out.md) · amended by [0058](0058-servers-of-plugins.md): the servers come with the plugin and are locked while it is there

**Context.** Importing a repository such as `obra/superpowers` or `langfuse/skills` brought its skills and nothing else. The owner wants such a repository to work completely: skills, commands, subagents, hooks and the MCP servers it bundles. 0041 declined hooks and server definitions, because both run something that nobody was asked about. That risk is real. So this decision takes them, and says who agrees to what, where it runs, and what it cannot do.

**What was found.** From the vendors' documents and by running the pinned CLIs without a network, against a stand-in for the model (`plugins.live.test.ts`, arm64, 2026-12-31):

| | Claude Code 2.1.358 | Codex 0.179.0 | Antigravity 1.6.7 |
| --- | --- | --- | --- |
| A plugin says what it is in | `.claude-plugin/plugin.json` | `.codex-plugin/plugin.json` | `plugin.json` and others |
| Loads a folder without an installer | `--plugin-dir`, for the one run | no | no |
| Commands | files, `/plugin:command` | custom prompts are deprecated, and not in the app server that the adapter uses | not in ACP |
| Subagents | Markdown | TOML in `~/.codex/agents` | Markdown in `~/.gemini/config/agents` |
| Hooks | callbacks of the SDK protocol; they run with `disableAllHooks`, so those of the repository stay off. No `SessionStart` among them | the same JSON; each hook has to be trusted by its hash (`hooks/list`, `config/batchWrite`) | `hooks.json` with names, other fields and events |
| A hook can answer "ask" | yes | read, but not supported: the call would go on | yes |
| A hook that breaks | the call goes on | the call goes on | the call goes on |
| MCP servers over stdio | in the MCP file | in the config | in the MCP file |
| Such a server gets | the whole environment of the CLI, with the login | what is named | the whole environment of the CLI, with the login |

The two repositories: superpowers has 15 skills and one hook (`SessionStart`), and folders for several harnesses. langfuse/skills has two skills. Neither has commands, subagents or servers.

**Decision.**

1. **A plugin is a record beside skills**, with the same scopes, versions and "on by default". An import reads the whole repository as one archive at a commit, in the control plane, and executes nothing. A marketplace file (`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`) offers its plugins to choose from.
2. **One neutral package.** `packages/domain` reads the format that all three vendors understand, Claude Code's, and keeps skills, commands, subagents, hooks, servers and all files. What it leaves out is in `notes`, each with the reason, and shown.
3. **Nobody stores what they have not agreed to.** `runs` is a hash of the hooks, the servers and every file that can be run. The page shows all of them. Adding the plugin needs that hash back, and the api computes it again itself. An update has two steps: look at the difference, then take it. When something else would run, the hash is needed again. The audit log has the start of the hash, and the commit.
4. **Hooks are run by one runner of ours** (`cli/hooks.ts`), on the machine, as the user of the harness, with the environment of the turn without the harness's login. The harness only says that something happens: Claude Code over its control protocol, Codex and Antigravity through a small relay and a socket that only this user can open. So a hook means the same everywhere, and every answer passes one place.
5. **A hook can take away, never give.** It can refuse a call, refuse a message, add context, ask for a person, and make the agent go on, at most 8 times in a turn. Dropped, and said in the chat: allowing a call, changed arguments, replaced results, changed permissions or modes, a title, a first message.
6. **`SessionStart` and `UserPromptSubmit` run before the message**, in every harness, and what they say stands in front of it with the name of the plugin. `SessionStart` runs once for each plugin and conversation, and again after the harness shortened the conversation.
7. **Commands are put in place on the machine**, from the pinned package: a message `/plugin:command words` becomes the text of the command. That is the same in all harnesses. Commands inside of a text (``!`…` ``) do not run.
8. **Servers over stdio are started by the harness**, through a small program that takes the login out of the environment and fills in `${NAME}` at that moment. No value of a secret gets into a file. The tool rules, approvals and modes apply to their tools as to all others.
9. **A server with an address becomes a connector that belongs to the plugin.** The harness never gets the address. Somebody who may add connectors at that scope adds one from the page of the plugin, with the address that the plugin names; the checks of addresses, the rules, the credentials and the sign-in are those of every connector. A session has it exactly as long as it has the plugin, and never by itself: the gateway asks for each call whether the plugin is still there, enabled, and allowed to have servers. When an update has the server at another address or drops it, and when the plugin is removed, the connector goes with everybody's credentials for it, because a credential is meant for the address that somebody saw. The values of headers in a plugin's file are never read; only their names help to fill in the form.
10. **Everything is written anew with each turn**, in the HOME of the harness. A plugin that was switched off is gone with the next turn. Only its own data folder stays while the session has it.
11. **Subagents get no model of their own.** The model that a plugin names would go around the models that the organization allows. They have the model of the session.
12. **Seven settings**, lockable like others: plugins at all, personal ones, hooks, servers, sources, owners of repositories, and the largest size. Hooks and servers are taken away on the machine's side of the turn, so switching them off works for plugins that exist.

**What each harness gets.**

| | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Skills, commands, MCP servers over stdio | yes | yes | yes |
| Subagents | yes | yes | yes |
| `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` | yes | yes | yes |
| `PreCompact`, `PostCompact`, `SubagentStart`, `SubagentStop` | yes | yes | no |
| `PostToolUseFailure` | yes | no | no |
| A hook that asks for a person | the person is asked | the call is refused | the call is refused |

Servers with an address work in every harness, because the gateway calls them and not the harness.

Not supported anywhere, and said at the import: hooks that are a prompt or a request instead of a command, hooks with a condition (`if`), `PermissionRequest`, `SessionEnd`, `Notification`, language servers, output styles, themes, monitors, `bin` and settings.

**Risks that remain.** A hook or a server is a program with the rights of the agent on this machine. It can read the workspace, reach the network as the agent can, and read files of the harness, such as the login that Codex keeps in a file while a turn runs. The machine is the boundary, as for every command of the agent. What is new is that nobody is asked before each run. That is why the word is needed once for each version, why administrators can switch it off, and why the page says it in plain words. A hook that breaks or takes too long does not stop a call, so a hook is no security control; the rules of the platform are.

**Alternatives.** *The vendors' own plugin managers*: three catalogues with their own trust, which could neither be locked nor audited, and no plugin of one works in another. *The hooks of each harness as they are*: three meanings of the same file, answers that give rights, and hooks of the repository that would run along. *Hooks in the control plane*: code of strangers next to the data of all tenants. *Skills only*, as before: what the owner asked to change. *Servers with an address in the config of the harness*: they would go around the gateway, its rules and its audit, and their credentials would be on the machine. *A connector for each such server at the import*: it would send calls to an address that nobody who may add connectors has looked at (changed by 0058: whoever adds the plugin sees the addresses and needs the right to add connectors). *Connectors of a project*: connectors belong to the organization or to a person. So a plugin of a project has one of the organization, which only its administrators can add; the page says so, and only sessions with the plugin can use it.

**Consequences.** Of two connectors with one name in a session, the one that was chosen counts, and that of a plugin is left out. Whoever gives a plugin to a session without `connector.use`, such as an API token that may only start sessions, gives it without its connectors: `session_plugins.without_connectors` keeps that, also for connectors that are added later, and the details of the session say why. That holds for plugins that are on by default, which nobody chose. Choosing by name a plugin that has connectors is refused then. Somebody who may use connectors takes the plugin out and chooses it again to have them. An address with a value of the machine in it (`${…}`) cannot be used; such a server needs a connector of its own. A new version of a CLI can change how it reports events; `plugins.live.test.ts` shows it without an account. A runtime from before this decision runs turns without plugins. Plugins written only for one harness's own format, without the parts above, bring nothing, and the import says so.
