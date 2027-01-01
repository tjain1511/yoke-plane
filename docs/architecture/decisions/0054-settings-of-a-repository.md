# 0054 · A repository does not configure the harness

**Status:** accepted · 2027-01-01

**Context.** A harness reads settings from the files of a repository. With Claude Code 2.1.358 and the adapter's own flags, `.claude/settings.json` of a cloned repository could set `ANTHROPIC_BASE_URL`. The next message then sent the login of the harness there, a stored subscription token as well as an API key, in Plan, Ask and Auto. It could also name a command that gives the key (`apiKeyHelper`), or credentials of a cloud, and it ran without a question. In Auto its hooks ran too. Codex trusted the repository in Auto: servers of `.codex/config.toml` started, and its variables reached every command.

**Rule.** In every mode and with every harness, files of a repository cannot

- (a) change where requests and the login go: address, proxy, headers, provider, token;
- (b) run a command that the platform did not ask about or allow;
- (c) give the agent more permissions.

Instructions, rules, skills, agents and commands of the repository keep working, except where a harness makes no difference between them and programs ([0034](0034-antigravity-over-acp.md)).

**Decision**

1. **Claude Code does not find the files.** `.claude/settings.json` and `.claude/settings.local.json`, in the directory of the turn and in each above it up to the top of the repository, are away while the CLI runs, and back afterwards. Git does not show it. This is the mechanism of 0034, now shared (`packages/harness-adapters/src/cli/set-aside.ts`). A key that a later version adds is closed too, because nobody reads the file.
2. **A short list is passed on,** as flags: `permissions.deny` and `permissions.ask`, `attribution` (without the address), `includeCoAuthoredBy`, `includeGitInstructions`, `language`, `outputStyle`, `claudeMdExcludes`. Rules that the CLI might not understand are left out, because one of them could make it refuse all flags.
3. **`env` is dropped as a whole.** An allow-list of variables would have to know every variable of the CLI, of Node, of the shell and of each tool that runs. A project that needs variables for its commands can have them as settings of the session.
4. **Hooks, and commands in the text of skills, are off in Auto too.** They were off in Plan and Ask. Hooks of plugins that a person added are run by the platform and are not affected.
5. **Codex trusts no repository, in no mode.** Nothing in `.codex` counts. Codex then skips `AGENTS.md` too, so the files from the top of the repository down to the directory of the turn are given to it as the user's.
6. **Antigravity** is covered by 0034. Its `.gemini/config.json` is among the files that are away, and no other file had an effect.

**A test has every documented key** of the settings of Claude Code, sorted by what a repository could do with it, and fails when the platform installs another version: whoever raises it has to look at the new keys. They are closed until then.

**Limits**

- A settings file that is written during the turn is used by Claude Code at once. Writing it is an action that the permission mode decides about; in Auto nobody is asked.
- The limits of 0034 for files that are away hold here as well: an editor and a terminal do not show them during a turn, the checkout is sparse, and `git add` of them wants `--sparse`.
- What a person starts by hand in a terminal reads the files as the vendor meant it, after its own question whether the folder is trusted.
- Commands that the agent runs, tests and build scripts for example, are programs of the repository. The permission mode decides about them.
- Servers of `.codex/config.toml` are [offered](0053-mcp-servers-of-the-harness.md#codex), as those of the other harnesses are. The platform reads the file itself, and Codex still does not trust it.

_Not chosen:_ **overriding the dangerous keys** with flags: an address and a helper can be overridden, but a variable cannot be removed, and a new key would be open. **`--setting-sources user`**, which the vendor recommends: tried, and the CLI then also skips instructions, skills and agents of the repository.
