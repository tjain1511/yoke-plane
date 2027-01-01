# 0022 · Sessions run tools without asking by default

**Status:** accepted · 2026-12-29, amended 2027-01-01 · asked for by the owner · builds on [0005](0005-in-vm-runtime-dials-out.md), [0012](0012-connector-gateway.md)

**Context.** Both adapters asked a person about every command and file change. In use that was one question after another, about work on a machine that exists for one session only and is thrown away.

**Decision.** A session has a permission mode: `auto`, `ask` or `plan`. The setting `session.permissionMode` gives the default, which is now **`auto`**. It can be locked, and its limit is the list of modes that may be chosen, so an organization can force `ask`.

- **`auto`** runs the harness's own tools without asking. The machine is the boundary. Where rules hold a tool back, the harness still asks and the rules answer.
- **`ask`** asks about everything that is not known to be harmless.
- **`plan`** reads and proposes. The adapters refuse what does not only read; they do not rely on the model following an instruction.
- `tools.builtinEffect` is now a ceiling, with the default `allow`: `ask` makes `auto` impossible, `deny` turns the tools off.
- **Connectors:** the rule of the connector decides in every mode, see the amendment. `plan` also refuses connector tools that their server does not mark as reading.
- **Before the change:** sessions that exist already are set to `ask`. A setting that somebody made is not touched.
- An open question is never answered by a change of the mode.

**Alternatives.** _Keeping `ask` as the default:_ safer, but people learn to press "Allow" without reading, and the owner decided against it. _A list of harmless commands in `ask`:_ it moves the line without removing the questions. _Letting `auto` cover connectors that ask only by their default:_ this was the decision until 2027-01-01, see the amendment.

**Consequences.** Nobody looks at a command before it runs. An agent that is misled, for example by a text in a repository, can use whatever the machine has: the files, the network, and the secrets and logins of the turn. That was possible before with one careless "Allow"; now it needs none. [security.md](../security.md) says what limits the damage. Automation follows the default too, so sessions from the API and webhooks run in `auto` unless they say otherwise.

`plan` is a different thing in each harness. Claude Code has a mode for it. Codex has one that only instructs the model, so the adapter refuses what is not a reading command. Antigravity gets rules that deny commands and changes. What counts as reading is a short list of commands (`packages/harness-adapters/src/cli/reading.ts`); anything unknown is refused.

## Amendment of 2027-01-01: a connector's rule decides in every mode

**What was wrong.** `auto` ran a connector tool without asking when only the connector's default said "ask". The page of the connector showed **Ask**, and the product allowed: an agent could delete and share files in somebody's cloud storage without a question. A default that a person had chosen was treated as one that nobody had decided about, because both are stored the same way.

**Decision.**

- **Modes are about the tools of the harness on the machine of the session.** The machine is the boundary there. A connector reaches outside of it, so its rule decides in every mode: `allow` runs, `ask` asks, `deny` refuses. `auto` never turns `ask` into `allow`, whether it comes from a rule, from the default, or from a default that nobody touched. `plan` still refuses what is not marked as read-only.
- **So that people are not asked at every call:** the switch for read-only tools lets reads through as before. An answer can count for longer: **Allow this tool for this session**, or **Always allow this tool**. It also answers calls of the same tool that wait in the same session.
- **"For this session"** is stored with the session, for one connector and one tool. It ends when a rule for the tool or the policy of the connector changes, and a lock beats it.
- **"Always"** writes the person's own rule for the tool, never the organization's. A personal connector has only one person, so there it is the connector's rule, which its page shows. Two rules for one tool, of which the page shows one, are no longer possible there.
- **Under a lock** neither is offered, and the api refuses it. A cap or a lock on `connector.defaultEffect` limits the default of connectors and not the rules for single tools, as on the page of a connector.
- **The page** shows for each tool what happens, and every mode in which something else does. The api computes that with the function that the gateway uses.
- **Servers of plugins:** one with an address is a connector, with all of the above. One that the harness starts is a program on the machine, so the permission mode and `tools.builtinEffect` decide about its tools; `auto` does not ask. The page of the plugin says so. `agent-browser` is a command in the shell and follows the rule for the shell.

**Alternatives.** _Changing only the label:_ true, but then there is no way to say "ask me before a write" for a whole connector in `auto`, which is what people expect of "Ask". _Setting existing connectors to `allow`:_ nobody would notice a change, and that is the problem: it would make the unsafe behaviour permanent without a decision. _Deciding by the name of a tool whether it writes:_ a guess.

**Consequences.** Existing connectors whose default is `ask` ask in `auto` from now on, also in sessions that are open. Sessions without a person, from webhooks or the API, wait until the approval expires and go on without the result; their connectors need `allow` for the tools that they use, or read-only tools allowed. No stored rule was changed.
