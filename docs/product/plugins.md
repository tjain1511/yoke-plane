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

## Its MCP servers stay with it

A plugin that needs an MCP server does not work without it. So its servers come and go with the plugin, and nobody can turn one off by itself. The panel of the session and the choice of connectors list them with **Required by** and the name of the plugin. To be without one, remove the plugin there. If two plugins need the same server, it stays until both are gone. A connector that you chose yourself stays too.

Each server adds the descriptions of its tools to every request to the model, which costs tokens. The page lists the servers before you add a plugin.

Some servers are on the internet instead of a program on the machine. For each, adding the plugin also adds a [connector](../architecture/decisions/0012-connector-gateway.md). If you have one for the same address, the plugin uses that.

- **Not ready** means that something is missing: a sign-in, a credential or a variable. The link beside it leads to where you add it. Until then the plugin works without that server.
- The rules of the connector decide in every permission mode: by default it asks before every call, in Auto too. You can deny single tools, but not all of them.
- For a shared plugin an administrator adds the connector, which comes with adding the plugin. A plugin of a project has one that belongs to the organization. Everybody sees it among the connectors, but only sessions with the plugin can use it.
- A session started with an API token that has `plugin.use` but lacks `connector.use` has plugins without their connectors. The panel says so; take the plugin out and choose it again to have them. Without `plugin.use` it has no plugins.
- If an update moves the server to another address, or removes it, its connector is deleted with all credentials for it, unless another plugin needs it. The new address gets a new one.
- If signing in works in another way than the platform found out, open the connector and choose **Set up its sign-in in another way**.
- An address with a `${…}` in it cannot be filled in. Add a connector of its own. The plugin stays "not ready".
- A plugin that was added before its servers came along has **Add connector** on its page.

## Update, switch off, remove

A plugin stays at the commit it was added from. **Read the repository again** shows what is newer: added, changed and removed hooks, servers and scripts. It is used only after you say so.

A disabled or removed plugin is gone from the next message of every session, and calls of its connectors are refused at once. Removing it deletes the connectors that came with it and the credentials for them, unless another plugin needs them.

## For administrators

**Settings → Rules and limits** has a group **Plugins**: whether they are allowed at all, personal ones, hooks, MCP servers, the ways to add one, the owners of repositories they may come from, and the largest size. Each can be locked. If MCP servers are turned off, a plugin that needs one cannot be added, and the page says why. Adding, updating and removing is in the audit log.

[Decision 0047](../architecture/decisions/0047-plugins.md) has the details and the table of what each harness supports.
