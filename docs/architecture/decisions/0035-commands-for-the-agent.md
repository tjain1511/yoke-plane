# 0035 · The agent opens the pull request with a command that it knows, and the control plane carries it out

**Status:** accepted · 2026-12-30 · asked for by the owner · builds on [0025](0025-git-credentials-on-demand.md), changes one point of [0026](0026-from-a-repository-to-a-pull-request.md)

**Context.** Agents are asked to "push it and open a pull request". Pushing works, because git asks for its credential ([0025](0025-git-credentials-on-demand.md)). For the pull request they reach for `gh`, which is not on the machine and would have no login there. They then said that they could neither push nor open one, although a person could do both with a button. Record 0026 said that a machine never asks for a pull request. That kept rights off the machine, but it left the agent without a way.

**Decision.**

- **A command under the name that agents use.** While a turn runs in a repository with an account, a directory of the platform is in front of the PATH of everything that the harness starts. It has `gh`, or `glab` for GitLab. `pr create`, `view`, `list`, `status` and `checks` take the usual options. Arguments with a meaning that the platform cannot honour are refused or named, never dropped in silence.
- **It holds nothing.** The command passes its arguments to the runtime over a socket that only the session's user can open. The runtime reads the state of the repository and sends `pull_request.request` over the connection that it has. The control plane opens the pull request with the account of the session's owner, by the same code as the button. So there is one pull request, the panel shows it at once, and the token of the machine still needs no right for it.
- **Everything is decided anew.** The turn runs on this very machine, the session is open, its owner is a member who may change the repository, the settings allow the host and the owner, the account is connected. The audit log has it as an action of the owner with `by: agent` and the turn.
- **Only during a turn.** People at a terminal have the button. The approval rules of the session apply to the command like to any other.
- **Anything else goes to the real program.** If an image has `gh`, it gets every other subcommand. With a token of its own in the session (`GH_TOKEN`), it gets all of them.
- **The agent is told.** In front of the first message of each harness session, and again when it changed, one short paragraph says where the repository is, that `git push` signs in by itself, and which command opens a pull request. It says so too when there is no account. It is text in the message, so it is the same for every harness.
- **Turns start in the repository**, with every harness, also after a pause and on another machine: `~/work/<name of the repository>`, or `<name>-2` when something else has that name.

**Alternatives.** _Installing `gh` on every machine:_ it needs a login there with every right that it uses, for the whole session, and there would be two programs for two hosts in every image. _A tool of the gateway (MCP):_ it works, but only in sessions with a gateway, costs context in every turn, and agents still try `gh` first. It can be added over the same frame. _Only telling the agent to ask the person:_ that is what people complained about. _A setting to forbid it:_ the agent can push already, and an approval rule can hold the command back; one can follow when somebody needs it.

**Consequences.** Reviewers, labels, merging and comments are not covered. A runtime from before this record offers no command, and a control plane from before it does not ask for one, so both keep working together. A harness that makes its PATH anew in a login shell reads it from a `.profile` in its private home. The name `gh` hides a real one only for the subcommands above.
