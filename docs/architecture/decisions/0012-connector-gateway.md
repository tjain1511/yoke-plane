# 0012 · One session-scoped MCP gateway for all connectors

**Status:** accepted · 2026-12-29 · refined by [0015](0015-gateway-token-and-stdio-placement.md) (stdio connectors run on the gateway) and [0016](0016-oauth-for-connectors.md)

**Context.** Users register any compatible MCP server once and use it in every harness, with their own login, shared definitions, per-call authorisation and immediate revocation. Tests with the real CLIs showed that all three harnesses accept a generic HTTP MCP endpoint, that a gateway can bind a session to a user's own upstream credential, and that harnesses do not pass denial reasons on.

**Decision.** Each session gets one gateway URL containing a session connector token. The gateway lists the tools of every connector the user may use, namespaced by connector, and on each call applies policy, requests approval when required, attaches the user's upstream credential and forwards. Remote connectors are reached only through the gateway. Stdio connectors run in the VM under a clean environment and are configured by the runtime from the same catalogue. Denials are emitted as gateway events to the session stream.

**Alternatives.** Configure each upstream server directly in each harness: needs per-harness secret placement, leaks upstream credentials into VMs and cannot revoke mid-session. A gateway per connector: more endpoints to configure and no single place for policy.

**Consequences.** No per-connector and no per-harness code for a new connector. The gateway is on the path of every remote tool call and must be highly available. Tool lists change between turns as grants change; refresh inside a long-running harness process is a known gap to test per harness.

## Amendment of 2027-01-02: two names, and only one of them changes

A connector has a **short name** (`name`) and a **name** (`display_name`). People asked to rename connectors. What each name is used for decided which one can change.

| | Used for |
| --- | --- |
| Short name | The names of tools (`<short name>__<tool>` at the gateway, and the server that a harness connects to itself), the rules that an adapter was given for a turn, open questions, events and audit entries of calls, the refusal of two with one name in a session, and the rule that the platform's server wins over one of the machine ([0053](0053-mcp-servers-of-the-harness.md)) |
| Name | What people read: lists, pages, choices, the panel, the labels of calls in a chat, and the note about what a turn started without |
| ID | Rules for tools, answers for a session, credentials, OAuth clients, sign-ins of a harness, sessions, webhooks, targets in the audit log |

**Decision.** Renaming changes the name. The short name is fixed when the connector is added, and the API refuses another one.

1. **Nothing has to move.** Everything that a person set up hangs on the ID. What hangs on the short name keeps its meaning, so a turn that runs, an open question and the calls that a harness remembers go on.
2. **The rules are those of adding one:** 1 to 120 characters, and two may have the same name, because lists show the short name beside it. The short name stays unique for its owner.
3. **Whoever may change the connector may rename it:** administrators one of the organization, and its owner a personal one. The audit log has `connector.rename` with both names.
4. **Labels of earlier calls show the new name,** because a chat looks it up by the short name. Texts that were written down keep the one before: lines about what a turn started without, and entries of the audit log.

**Not chosen: a short name that changes.** Each running turn would need the names it began with, at the gateway, in the adapters and for questions, and a list of earlier names would have to keep the labels of old calls. A conversation that goes on would contain calls of tools that are not there any more, and models repeat them. What it would give is a nicer name in front of a tool, which people rarely see.

**What this leaves.** An agent does not know the new name: who asks for it by a name that has nothing to do with the short one may have to say which tools are meant. Another short name needs another connector, with its rules and sign-ins set up again.
