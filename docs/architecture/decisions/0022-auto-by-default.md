# 0022 · Sessions run tools without asking by default

**Status:** accepted · 2026-12-29 · asked for by the owner · builds on [0005](0005-in-vm-runtime-dials-out.md), [0012](0012-connector-gateway.md)

**Context.** Both adapters asked a person about every command and file change. In use that was one question after another, about work on a machine that exists for one session only and is thrown away.

**Decision.** A session has a permission mode: `auto`, `ask` or `plan`. The setting `session.permissionMode` gives the default, which is now **`auto`**. It can be locked, and its limit is the list of modes that may be chosen, so an organization can force `ask`.

- **`auto`** runs the harness's own tools without asking. The machine is the boundary. Where rules hold a tool back, the harness still asks and the rules answer.
- **`ask`** asks about everything that is not known to be harmless.
- **`plan`** reads and proposes. The adapters refuse what does not only read; they do not rely on the model following an instruction.
- `tools.builtinEffect` is now a ceiling, with the default `allow`: `ask` makes `auto` impossible, `deny` turns the tools off.
- **Connectors:** `auto` also runs a connector tool that would ask only because of the connector's general default. A rule for the tool, by an administrator or by the user, a lock, and a locked or limited `connector.defaultEffect` still ask. `plan` refuses connector tools that their server does not mark as reading.
- **Before the change:** sessions that exist already are set to `ask`. A setting that somebody made is not touched.
- An open question is never answered by a change of the mode.

**Alternatives.** _Keeping `ask` as the default:_ safer, but people learn to press "Allow" without reading, and the owner decided against it. _A list of harmless commands in `ask`:_ it moves the line without removing the questions. _Leaving connectors out of `auto`:_ they act outside the machine, which speaks for it. But adding a connector to a session is already a decision, and the rules above stay for those that need more.

**Consequences.** Nobody looks at a command before it runs. An agent that is misled, for example by a text in a repository, can use whatever the machine has: the files, the network, and the secrets and logins of the turn. That was possible before with one careless "Allow"; now it needs none. [security.md](../security.md) says what limits the damage. Automation follows the default too, so sessions from the API and webhooks run in `auto` unless they say otherwise.

`plan` is a different thing in each harness. Claude Code has a mode for it. Codex has one that only instructs the model, so the adapter refuses what is not a reading command. Antigravity gets rules that deny commands and changes. What counts as reading is a short list of commands (`packages/harness-adapters/src/cli/reading.ts`); anything unknown is refused.
