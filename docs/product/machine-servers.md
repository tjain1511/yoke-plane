# MCP servers on the machine

You can add MCP servers to the agent's own program, the way its vendor documents it, and use them in the chat. This works with Claude Code and Codex. Servers that a repository names can be used with Antigravity too.

Open **Terminal** in a session and type, for example:

```
claude mcp add --transport http docs https://mcp.example.test/mcp
claude mcp login docs
```

With Codex:

```
codex mcp add docs -- npx -y docs-server
codex mcp login docs --no-browser
```

For a server with an address, `codex mcp add docs --url https://mcp.example.test/mcp` starts a sign-in by itself and waits for a browser on the machine. Stop it with Ctrl+C and use `codex mcp login` as above. Of what you set for Codex in a terminal, the chat uses only the servers and their sign-ins.

For the sign-in, open the address that the command prints, and paste the address where your browser ends up back into the terminal. The next message in the chat can use the server.

- **Where you see them:** in the panel of the session, under **Connectors**, as **Added on this machine**: connected, needs a sign-in, or what went wrong. **Remove** takes one out, with its sign-in.
- **Who is asked:** the permission mode decides about their tools, as about the agent's commands. In Auto nobody is asked. There are no rules for single tools.
- **The same name twice:** a connector of the session wins. The chat says which of yours is not used.
- **A new machine starts without them.** For a server that should follow you to every session, add a [connector](../development/setup.md#connectors). If you signed in to it here already, you may be able to [keep that sign-in](harness-connectors.md#keep-a-sign-in-from-a-machine).

## Servers of a repository

A repository can name servers in its file `.mcp.json`. They can start programs, so they are only offered: the chat and the panel show what each would run, and **Enable** uses it in this session. If the repository changes one, you are asked again. Look at it first, as at any program from somebody else.

For Codex it is the file `.codex/config.toml`. Nothing else in it is used.

With Antigravity the same holds for the servers in `.agents/mcp_config.json` and in plugins of the repository. Hooks, plugins, agents and workflows of a repository are never used there. The files that name them are away while the agent works, and back afterwards.

## For administrators

**Settings → Rules and limits** has two rules, which can be locked: **MCP servers added on the machine** switches all of this off, and **MCP servers of repositories** chooses between ignoring them, offering them and using them without asking.

Calls to these servers do not pass the connector gateway, so they are not in the audit log. That somebody enabled or removed one is. [The decision](../architecture/decisions/0053-mcp-servers-of-the-harness.md) lists what this does not protect from.
