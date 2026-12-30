# 0036 · A session has a list of repositories, and a setting says whether git reaches only those

**Status:** accepted · 2026-12-31 · asked for by the owner · builds on [0025](0025-git-credentials-on-demand.md) and [0035](0035-commands-for-the-agent.md)

**Context.** A change often needs two repositories, for example a service and its client. A session had exactly one. People worked around it by letting the agent clone the second one, which worked only as far as the token reached and left it without changes, commits and pull requests in the app. The other question was how much of an account a session should reach: only what was chosen for it, or everything.

**Decision.**

- **A list, and the first is home.** A session has up to ten repositories, each with an ID and a position. They are cloned side by side in `~/work`. The harness starts in the first. If that one cannot be cloned, the turn fails, because there is nowhere to work. If another one cannot, the turn goes on, and the agent and the person are told.
- **The routes stay.** `/sessions/:id/repository` and what is below it take `?repositoryId=`, and without it mean the first. `repository` of a session stays and is the first of `repositories`. Clients and runtimes from before this record keep working, for one repository.
- **Every step names its repository**: events, operations of a person, and the pull request that the agent asks for, which is of the repository that its command runs in.
- **`git.repositoryAccess` is a setting**, from the platform down to a person, with locks. `selected`, the default: git in the machine gets a credential for the repositories of the session and nothing else. `account`: for every repository that the account of the owner reaches at that host, as long as the owner of the repository is allowed (`git.allowedOwners`).
- **The control plane enforces it**, where the credential is given out, at every request. The machine cannot decide it, a change counts at once, and the audit log names the repository.
- **The helper answers outside of the clones only with `account`.** Otherwise git there would ask in vain.

**Alternatives.** _All of the account by default:_ convenient, but an agent that reads a hostile text could fetch any private repository of the person. _Choosing the access for each session in the composer:_ one more choice for everybody at every start; the setting has a scope for a person, and organizations can lock it. _A route for each repository (`/repositories/:id/…`) in place of the query:_ cleaner alone, but it would have doubled every route or broken what uses them.

**Consequences.** What the machine holds is limited by the kind of account. The App makes a token for one repository. A pasted token is given as it is, so a program that takes it from git's answer could use it for whatever the token reaches; the setting then stops git, not that program. Fine-grained tokens for few repositories, or the App, close that. Ten clones cost time and disk on a small machine; they run one after the other.
