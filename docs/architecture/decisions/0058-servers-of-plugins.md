# 0058 · A plugin brings its MCP servers, and they stay while it is there

**Status:** accepted · 2027-01-02 · asked for by the owner · amends [0047](0047-plugins.md) (points 8, 9 and 12) · builds on [0012](0012-connector-gateway.md), [0053](0053-mcp-servers-of-the-harness.md)

**Context.** Many plugins do nothing without an MCP server. Somebody who adds such a plugin expects it to work, and nobody should be able to break it by turning off a server whose purpose they do not know.

**What was there.** Found in the code, and with the pinned CLIs without a network (`plugins.live.test.ts`):

| A server of a plugin | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| A program in the plugin (stdio) | Started by the CLI from the adapter's MCP file | Started from `config.toml`, with the names of its variables | Started from its MCP file |
| An address | Not delivered. Nothing happened until somebody added a connector on the page of the plugin | the same | the same |
| Its name is that of a chosen connector | The connector counted, the plugin's was left out without a word | the same | the same |
| Its name is that of a server added on the machine | The one on the machine is not used, and the chat says so | the same | the same |

So programs came along, but the panel did not show them, and where an administrator had turned off servers of plugins they were missing without a word. Connectors could be deleted, disabled or denied alone.

**Decision.**

1. **Adding a plugin adds the connectors it lacks**, in the same transaction. Enabling it, making it a default and taking an update do the same. The way to sign in comes from the names of the headers in the plugin's file, or else from what the address says about itself. That is asked before the transaction opens. The rules are `connector.defaultEffect`, everybody has their own credential, and the address is checked as for every connector.
2. **A connector that is there for the same address is used**, and none is added. The order is: one that is chosen for the session, the plugin's own, one of the organization, a personal one. A personal connector serves only a personal plugin of the same person. What a project's plugin brought serves only plugins of that project.
3. **Who needs what is worked out when it is read**, from the plugins that the session has now (`getSessionServers`). Nothing is stored or counted. Two plugins can need one connector, and it goes with the last of them. What somebody chose themselves stays when the plugin goes.
4. **The servers are locked while a plugin needs them.** A request that leaves one out of a session is answered with 409 and the names of the plugins (`required_by_plugin`). The same holds for disabling, deleting or denying as a whole a connector that came with a plugin. The pages show it with "Required by …", say why, and offer to remove the plugin.
5. **Single tools can still be set to "Ask" or "Deny".** That is how somebody gives a plugin less than it wants, and the plugin goes on with its other tools. Only a default of "Deny" without an exception for reading is refused, because then nothing would work.
6. **An ordinary connector stays in the hands of who manages it.** They can disable or delete it although a plugin uses it: it was there first, and stopping access must never wait for a plugin. The plugin then says what is missing. The quick way to stop a connector that came with a plugin is to disable the plugin, which ends its calls at once.
7. **A plugin that cannot have its servers is refused with the reason**: servers of plugins are turned off; a personal connector would be needed and those are not allowed; new connectors deny everything here; the address is not `https`; the person may not add connectors. Plugins that are on by default are left out of a session then. A session that has one already keeps it, and it says what does not work.
8. **Not ready is said, not refused.** A missing sign-in, credential or variable does not keep somebody from adding the plugin, because they solve it after that. The page before adding names it, the page of the plugin and the choosers say "Not ready" with a link to the sign-in, and a turn without the connector says so as for every other connector.
9. **When a plugin gives a connector up**, because it is removed or the server moved, another plugin of the same owner that needs the address takes it over with its credentials. Otherwise it is deleted with them.

**Alternatives.** *Chosen connectors written into the session with the plugin*: a count that can go wrong, and nobody could tell them from a person's choice. *Connectors that belong to the session*: a sign-in for each session. *The address in the config of the harness*: declined in 0047. *Refusing a plugin until everything is signed in*: a sign-in needs the connector first. *No denying of single tools*: it would take a control away from the person that the plugin works for.

**Consequences.** Every server adds the descriptions of its tools to every request, and the pages say so. The address of a plugin's server is asked once without credentials before the plugin is stored; the page lists the addresses before that. A plugin from before this decision gets its connectors when it is enabled or updated again, or from **Add connector** on its page. A personal plugin that used the connector of an organization's plugin shows "missing" when that one goes, and is enabled again to get its own. An address with a value of the machine in it still needs a connector of its own, and the plugin stays "not ready". Programs on the machine still have no rules for single tools.
