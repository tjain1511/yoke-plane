# Skills

A skill is a set of instructions with a name, such as how your team writes commit messages, and files that belong to it. The agent sees the name and the description of each skill of its session, and reads the rest when a task calls for it. One skill works with Claude Code, Codex and Antigravity alike.

## Add one

**Settings → Skills → Add skill**, in one of three ways:

- **Write it.** A name, what it does, when to use it, and the instructions in Markdown. A template is a good start.
- **Upload** a folder or a zip file with a `SKILL.md` in it. If there are several skills, choose which to add.
- **From a repository** on GitHub or GitLab, by its address and, if you like, a folder and a branch. A private one is read with your [git account](git.md). You get a copy of one commit; **Read the repository again** takes the newest.

Then choose who has it: only you, the people of a project, or everybody in the organization. Administrators add the shared ones. With **on by default**, new sessions have it without a choice.

Never write a password or a key into a skill. Everybody who can use the skill can read it, and so can the agent.

## Use one

- For a new session, beside the message box.
- In a running session, in its panel under **Skills**; the first one comes with **Add…**. A change applies from the next message on.

The chat shows a line when the agent used a skill.

A skill does not allow anything. If its instructions run a script, the session asks as it does for every command. Fields of an imported `SKILL.md` that would give rights are left out, and the page tells you which.

## Change, switch off, remove

Every change of the text or the files makes a new version, which sessions use from their next turn on. The older ones stay readable. A disabled skill stays in the sessions that have it, but the agent no longer gets it. A removed one is gone.

## For administrators

**Settings → Rules and limits** has a group **Skills**: whether people may add their own, which of the three ways are allowed, and how large a skill can be. Each can be locked. Adding, changing and removing skills is in the audit log, without their text.

A repository that also has commands, hooks or MCP servers is a [plugin](plugins.md). Add it there to get all of it. Imported here, it only brings its skills.
