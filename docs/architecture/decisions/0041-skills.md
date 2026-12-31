# 0041 · Skills are the platform's, and each harness gets them in its own format

**Status:** accepted · 2026-12-30 · asked for by the owner · the part "Plugins" is superseded by [0047](0047-plugins.md) · builds on [0005](0005-in-vm-runtime-dials-out.md), [0025](0025-git-credentials-on-demand.md), [0028](0028-images-in-postgresql.md)

**Context.** People want to give their agents reusable instructions, "generic for all harnesses, like MCP". Connectors are generic because MCP is one protocol that every CLI speaks. For instructions there is a common shape, a folder with a `SKILL.md`, but each CLI looks for it somewhere else, tells the model about it differently and opens it with another tool.

**What was found.** From the vendors' documents and by running the pinned CLIs without a network, against a stand-in for the model (2026-12-30):

| | Claude Code 2.1.358 | Codex 0.179.0 | Antigravity 1.6.6 |
| --- | --- | --- | --- |
| Format | `SKILL.md` with front matter; more fields of its own, some of which give rights | `SKILL.md`, name and description | `SKILL.md`, name and description |
| Of the person | `~/.claude/skills` | `~/.agents/skills`, `~/.codex/skills` | `~/.gemini/config/skills` and others |
| Of the repository | `.claude/skills` | `.agents/skills`, `.codex/skills`, also when the folder is not trusted | not tried |
| What the model sees first | names and descriptions | names and paths only, unless `omit_skill_descriptions = false` | names and descriptions |
| How it opens one | the tool `Skill` | the shell, with `cat` | the tool `read_file` |
| Does it ask in Ask mode | no, if the front matter has only name and description | yes | yes |
| A change between two turns of a conversation | seen | seen | seen |
| Limits it documents | description cut at 1,536 characters; under 500 lines advised | the list has 2 % of the context or 8,000 characters | name 64, description 1,024 characters; 46,080 bytes of a file at once |
| To know | replaces `$ARGUMENTS` and runs commands written as ``!`…` `` in the text | has skills of its own besides | |

The documents: [Claude Code](https://code.claude.com/docs/en/skills), [Codex](https://learn.chatgpt.com/docs/build-skills), [Antigravity](https://antigravity.google/docs/skills.md).

**Decision.**

- **One neutral record.** A skill is a name, a description, when to use it, instructions in Markdown and optional files. It belongs to an organization, a project or a person. Every change of its content is a new version, which never changes. Its bytes are behind `SkillStore` in `packages/db`, in PostgreSQL, like images. Limits: 4 MB and 64 files, less by setting.
- **One delivery, three renderers.** `turn.start` names the versions of the turn. The runtime asks for those it does not have, in parts, over its own connection, and checks their digest. The api answers only for the turn this machine was given. The adapter then writes them where its CLI looks: a `SkillFormat` says the folder, how a call opens a skill, and whether the text needs care. Nothing knows a skill by its name.
- **Every turn writes them anew**, in the HOME of the harness and never in the repository. So a skill that was switched off is gone with the next turn, whatever the agent did to it is over, and another machine or provider gets the same.
- **A skill gives no rights.** The front matter has a name and a description, nothing else; what an import had besides is dropped, and the person is told. Claude Code's text replacement and commands in the text are off. Reading the files of a chosen skill needs no approval, in any harness. Running a script of it needs what every command needs.
- **An import is a copy.** An upload or a repository is read by the control plane, and shown before anything is stored. A repository is read with the git account of the person or as everybody can, over the API of the host, pinned to a commit. It changes only when somebody presses refresh.
- **Skills are not secrets.** They are readable by everybody who can use them, and by the agent. The form says so. Nothing of their text is in the audit log.
- **Three settings**, lockable like others: whether people may add their own, the allowed sources, and the largest size.

**Plugins.** All three vendors have something they call plugins or extensions: a bundle of skills, commands, connectors, hooks and subagents, each in its own format and with its own installer. What they have in common is skills and MCP servers. So here a bundle is **a folder or repository with several skills**, and an import offers all of them at once. Not taken, and why:

- *Connector definitions in a bundle*: a connector is registered by an administrator, with rules and checked addresses. A file that adds one would go around that.
- *Hooks*: commands that run without anybody asking. That contradicts "a skill gives no rights".
- *Commands and subagents*: no format that two harnesses share.
- *The vendors' plugin managers*: three catalogues, each with its own trust, none of which the platform could lock or audit.

**Alternatives.** *Skills as a connector* (an MCP server with a tool "read skill"): works everywhere, but the model would not know when to use one, and scripts would not be on the machine. *Writing into the repository*: the agent would commit them. *An index in the first message*: only needed for a harness that finds no skills itself; all three do, so it is not built. *Cloning in the machine*: needs the person's credential there, and gives another content each time.

**Consequences.** A harness that changes its folder or its tool needs a change in one adapter, and `skills.live.test.ts` shows it against the real CLI without an account. A runtime from before this decision runs turns without skills. The skills in a repository, which the CLIs find themselves, still work and are not shown in the app.
