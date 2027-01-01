# 0053 · MCP servers of the harness itself

**Status** Accepted, 2027-01-01, for the servers on a machine with Claude Code. Extends [0015](0015-gateway-token-and-stdio-placement.md), [0022](0022-auto-by-default.md) and [0047](0047-plugins.md).

Until now a chat turn knew the MCP servers of the platform only: connectors through the gateway, and those of plugins. What a person added to the harness in a terminal of the same machine was never used, for two reasons: the adapter gives Claude Code a file of its own with `--strict-mcp-config`, and a terminal had another home than a turn, so a sign-in there went to files that no turn reads.

## Servers that somebody added on the machine

1. **One configuration.** Terminals, SSH and editors get the documented variable of the harness for its folder (`CLAUDE_CONFIG_DIR` for Claude Code), set to the one that turns use. So `claude mcp add` and `claude mcp login`, typed in a terminal, are what the next turn sees. `HOME` of the person stays as it is, and so does the place of the harness's login. The variable applies to shells that start after the machine has the new runtime.
2. **The adapter reads them and stays strict.** Before each turn it reads the servers of the user and the local scope and writes them into its own file beside those of the platform. The strict flag stays: what runs is what the adapter wrote, and nothing that it did not look at.
3. **The platform's win.** A server with the name of a connector or of a plugin's server is not used, and the person is told which. So are names that could be taken for a tool of the gateway (`yoke`, `__`). Between two of the person's, the local one wins, as in the CLI.
4. **Their tools follow the permission mode**, like a command of the agent: in Ask each call is a question, in Auto nobody is asked. They are the person's additions to their own machine. Rules for single tools exist for connectors only.
5. **A repository's are offered.** `.mcp.json` of a cloned repository can name a program to start. Such a server is listed with everything that it would run, and used only after the owner of the session enabled it for this session. What is agreed to is the hash of its whole definition, so a changed one is asked about again.
6. **They live and end with the machine.** The panel says so, and points to connectors for what should follow a person.
7. **Two settings**, both lockable: `harness.machineServers` (on) switches all of this off; `harness.repositoryServers` is `ignore`, `offer` (default) or `use`.

The adapter reports the servers with their state as the CLI sees it (`mcp_status`), only when something changed. The api keeps the last report, so the panel has a list while the machine sleeps. While it runs, the machine is asked. Removing one runs the CLI's own `mcp logout` and `mcp remove`.

## What this does not protect from

- The agent runs as the same user as the person's shell. It can read what these servers need, and it can add one itself, which then counts as the person's. The permission mode decides about the command that does so.
- Enabling covers the definition, not the files that it runs. A repository can change its `server.js` without a new question, as it can change its tests.
- Their calls do not pass the gateway: no rules for single tools, no check of the address, no audit row for a call. The conversation has the call and its result.
- The settings of the CLI that somebody makes in a terminal now count for turns too. The rules of the platform are given as flags and win.
- A server that does not answer can delay the start of a turn, by up to 30 seconds.
- The login of the harness is not given to these servers, and references to its variables in their address and headers are emptied.

## Not chosen

- Dropping the strict flag. The CLI would also start what a repository brings, and a name clash would be decided by the CLI.
- Moving the person's `HOME` into the harness's folder. Every other program would put its files there.
- Hiding these tools behind rules like those of connectors. Nobody else can see or use them, and there is no list of tools before the first use.

## Not yet

Codex and Antigravity, and servers that the harness connects to with one sign-in per person for all sessions.
