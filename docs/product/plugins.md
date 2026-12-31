# Plugins

A plugin is a folder that somebody packed for coding agents. It can have skills, commands, subagents, hooks and MCP servers. You add it once, and sessions with Claude Code, Codex and Antigravity use it.

## Add one

**Settings → Plugins → Add plugin**:

- **From a repository** on GitHub or GitLab. If it lists several plugins, choose one. A private repository is read with your [git account](git.md).
- **Upload** a folder or a zip file.

Nothing is stored yet. The page shows everything the plugin has, what it runs, what it leaves out, and what each harness gets.

**Look at hooks, MCP servers and scripts before you add it.** They run on the machine of a session without a question, with everything the agent can reach there. Add a plugin only if you trust its author. A plugin that runs something needs your word for it.

Then choose who has it: only you, one project, or everybody. Administrators add the shared ones. With **on by default**, new sessions have it without a choice.

## Use it

Choose plugins beside the message box of a new chat, or later in the session details. A change applies from the next message on.

- **Commands**: type `/` and choose one. `/name:command` followed by your words works the same in every harness. The skills of a plugin are in the list too.
- **Skills**: the agent opens them when a task needs them.
- **Hooks** run at their moments, for example when a conversation starts. The chat shows each run that said something, with its output.
- **MCP servers**: their tools appear like those of a connector, and your rules and approvals apply.

If a server needs a variable, the page names it. Give it to the session with a [connection](../architecture/decisions/0042-connections.md).

## What a plugin cannot do

It cannot allow anything, change the permission mode, or change your settings or connectors. If a hook tries, that is dropped, and the chat says so. A hook can refuse a call or a message.

MCP servers with an address are not started from a plugin. Add them as a connector.

## Update, switch off, remove

A plugin stays at the commit it was added from. **Read the repository again** shows what is newer: added, changed and removed hooks, servers and scripts. It is used only after you say so.

A disabled or removed plugin is gone from the next message of every session.

## For administrators

**Settings → Rules and limits** has a group **Plugins**: whether they are allowed at all, personal ones, hooks, MCP servers, the ways to add one, the owners of repositories they may come from, and the largest size. Each can be locked. Adding, updating and removing is in the audit log.

[Decision 0047](../architecture/decisions/0047-plugins.md) has the details and the table of what each harness supports.
