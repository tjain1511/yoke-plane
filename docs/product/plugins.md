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

Choose plugins beside the message box of a new chat, or later in the panel of the session. A change applies from the next message on.

- **Commands**: type `/` and choose one. `/name:command` followed by your words works the same in every harness. The skills of a plugin are in the list too.
- **Skills**: the agent opens them when a task needs them.
- **Hooks** run at their moments, for example when a conversation starts. The chat shows each run that said something, with its output.
- **MCP servers**: they run on the machine, and the permission mode decides about their tools like about the agent's own commands. In Auto nobody is asked. There are no rules for single tools.

If a server needs a variable, the page names it. Give it to the session with a [connection](../architecture/decisions/0042-connections.md).

## What a plugin cannot do

It cannot allow anything, change the permission mode, or change your settings or connectors. If a hook tries, that is dropped, and the chat says so. A hook can refuse a call or a message.

## MCP servers with an address

Some plugins name a server on the internet instead of a program. The page of the plugin lists it with **Add connector**. The steps are those of every [connector](../architecture/decisions/0012-connector-gateway.md), with the address filled in: choose how to sign in, give it a name, add your credential. Its rules decide in every permission mode: by default it asks before every call, in Auto too, until you change that.

- Sessions have this connector while they have the plugin. You cannot choose it by itself.
- A session started with an API token that has `plugin.use` but lacks `connector.use` has plugins without their connectors. The panel of the session says so; take the plugin out and choose it again to have them. Without `plugin.use` it has no plugins.
- For a personal plugin you add it yourself. For a shared one an administrator does.
- A plugin of a project also needs an administrator, because its connector belongs to the organization. Everybody sees it among the connectors, but only sessions with the plugin can use it.
- If an update moves the server to another address, or removes it, the connector is deleted, and so are all credentials for it. Add it again if you trust the new address.
- An address with a `${…}` in it cannot be filled in. Add a connector of its own.

## Update, switch off, remove

A plugin stays at the commit it was added from. **Read the repository again** shows what is newer: added, changed and removed hooks, servers and scripts. It is used only after you say so.

A disabled or removed plugin is gone from the next message of every session, and calls of its connectors are refused at once. Removing it deletes its connectors and the credentials for them.

## For administrators

**Settings → Rules and limits** has a group **Plugins**: whether they are allowed at all, personal ones, hooks, MCP servers, the ways to add one, the owners of repositories they may come from, and the largest size. Each can be locked. Adding, updating and removing is in the audit log.

[Decision 0047](../architecture/decisions/0047-plugins.md) has the details and the table of what each harness supports.
