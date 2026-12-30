# 0037 · Files, history and outputs of a session: questions to the machine, copies of what counts

**Status:** accepted · 2026-12-30 · asked for by the owner · builds on [0005](0005-in-vm-runtime-dials-out.md), [0018](0018-remote-access-relay.md), [0026](0026-from-a-repository-to-a-pull-request.md), [0028](0028-images-in-postgresql.md)

**Context.** People want to look at the files on the machine, at commits, and at what a session produced, without a terminal. The files exist only on the machine, which is untrusted, sleeps, and is destroyed in the end. The runtime dials out and any api process may hold its connection. A session can have several repositories. The workspace also has the runtime's own state (`.yoke`), with the logins of harnesses.

**Decision.**

- **One request, one answer, for reading only.** `packages/contracts/src/workspace.ts` has a closed set of questions: `overview`, `list`, `search`, `file`, `log`, `commit`, `compare`, `diff`. Every one that is about a repository names it by its path, so several are no special case. Every answer has a limit: 500 entries, 512 KiB of a file or a diff, 100 commits, 1000 changed files. The machine answers four at a time, also during a turn.
- **A question is a row, and is gone when it was read.** Like a repository operation it is written first and sent by whichever process holds the machine, but the HTTP request waits for the answer (20 seconds) instead of the browser asking again. `workspace_requests` is an unlogged table, because answers can have contents of files: they are in no write-ahead log and no backup, the row is deleted by whoever reads it, and what nobody came for by the next question.
- **The machine decides what a path is.** The control plane refuses `..` and absolute paths. The runtime resolves every link and refuses what then lies outside of the workspace, in the top-level `.yoke`, or in any `.git`. It opens the file without following a link and asks Linux where the open file really is, because an agent can change a folder in between. Git runs without its file monitor, external diffs and text filters. Known secrets of the session are masked in every answer, in files with `*` of the same length so that offsets stay right.
- **This is not a wall around the agent.** Agent and runtime are the same user of the machine, so an agent can copy a login into a file with another name. The masks and rules keep people from seeing one by accident, and keep one session's viewer inside its own workspace. Isolation between sessions is the machine.
- **Files are for the owner of the session.** `workspace.read` belongs to members for their own sessions. Admins see outputs, as they see the conversation, and not files. API tokens do not have it. Downloads are in the audit log, with the path.
- **Artifacts are copies.** After each turn, before its closing event, the runtime hands over what is new in `outputs` at the top of the workspace, beside the repositories so that nothing lands in a commit. The variable `YOKE_OUTPUTS` names it, and the note in front of the first message of a harness session says what belongs there: without it, Claude Code saved a result into the repository, where nothing keeps it. The tool `register_artifact(path, title)` of the gateway keeps another file, or gives one a title. The control plane checks the size, the room of the session and the SHA-256, and decides by the bytes what a file is. A new file at the same path replaces the old one. The bytes are in `artifact_contents` behind `ArtifactStore`, as images are.
- **A deleted artifact stays deleted.** Its row remains without the bytes, so the same file is not taken again after the next turn. A changed file is, and so is one that the agent registers by name.
- **The last overview is kept.** Repositories, branches and commits that were not pushed are stored after each turn, so the outputs can be read when the machine sleeps or is gone.
- **Older runtimes keep working.** `workspace` in the hello says what a runtime can. Without it the web app says that the machine is too old, no turn is told to keep anything, and no question is sent.

**Consequences.**

- Every session with a new runtime gets the address of the gateway, also without connectors, unless `workspace.artifactsEnabled` is off. A machine that cannot reach the gateway works as before, without the tool. Files in `outputs` are kept all the same.
- The end of a turn waits for its artifacts, 45 seconds at most.
- An artifact has at most 25 MB (10 MB unless somebody changes it), 100 MB for a session, and one process puts eight together in memory at once.
- Repositories are cloned without old contents (`--filter=blob:none`). Looking at an old version asks the git host, with the credentials of the session, and fails when the host does.
- Somebody who looks at files counts as active, so a machine is not paused under them.
- Secrets that a session no longer uses are not known, and so not masked.

**Not taken.** Reading files through the terminal connection (needs a grant and a shell for every look, and nothing could be bounded). Copying the whole workspace to the control plane (size, and secrets in it). HTML artifacts shown as pages (they would run in the app's origin; they are downloaded).
