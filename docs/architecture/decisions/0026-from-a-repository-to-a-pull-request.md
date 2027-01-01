# 0026 · The machine commits and pushes, the control plane opens the pull request

**Status:** accepted · 2026-12-30 · asked for by the owner · builds on [0025](0025-git-credentials-on-demand.md) · [0035](0035-commands-for-the-agent.md) lets the agent open the pull request too

**Context.** A session can clone a private repository and push to it. What it changed was visible only in the terminal, commits were up to the agent, and a pull request had to be opened at the host. People also work with GitLab. The files are on a machine that is not trusted and may pause or disappear at any time; the account of the person is in the control plane.

**Decision.**

- **A branch per session.** After the clone the runtime makes a branch from the one that was asked for. Its name comes from a setting (`git.branchPattern`), is fixed when the session is created and always has a short id in it. The branch it was made from is the base: changes are compared with it, and pull requests go there. The product itself never commits or pushes on the base branch. Sessions without an account, from a public address, stay on what was cloned.
- **The machine reports, the control plane keeps the last report.** After each turn the runtime compares the files with the base branch and sends counts, up to 300 files and up to 50 commits. The report is one JSON column. The content of files is not stored: a diff is fetched from the machine when somebody opens it, is limited in size, and is deleted with the other old operations.
- **Actions are rows.** Refresh, diff, commit and push are entered in `repository_operations`, and the api that holds the machine's connection sends them, once. The caller polls. A lost answer ends as `timed_out` and is never repeated by the platform: a person who looks again is better than a second commit.
- **Commit and push happen on the machine**, where the files and the hooks are, with the credential path of 0025. They are refused while a turn runs. A push never forces.
- **The pull request is opened by the control plane** with the account of the person. A machine never asks for one (since [0035](0035-commands-for-the-agent.md) the agent of a running turn can), so a token that is made for a machine does not need that right, and the state can be refreshed while the machine sleeps.
- **No webhooks from the host.** The state is asked for when the session is opened, after turns and after pushes, at most every ten seconds.
- **GitLab is a second implementation of the same interface**, with personal access tokens. The api and the web app ask the host what it calls a pull request and whether it has Apps; they never compare names of hosts. `owner/name` became a path of any depth.
- **A right of its own.** `repository.change` covers diffs, refreshing, commits, pushes and pull requests, and only the owner of a session can use it. Reading the session shows the report without the content of files.

**Alternatives.** _Letting the agent do it all:_ works already and stays possible, but costs a turn, differs by model, and leaves the platform without knowledge of the pull request. _Committing through the API of the host:_ files would pass through the control plane, hooks would not run, and the machine's clone would be behind its own branch. _Opening the pull request from the machine:_ every machine would need a token with that right. _A synchronous request to the machine:_ a hook can take minutes, and the api that gets the request may not be the one with the connection. _Webhooks:_ fresher, but need a public address, a secret for each repository and rights that people cannot always give. _OAuth for GitLab:_ better than a token, but it needs an application at every GitLab and another refresh flow; it fits behind the same interface later. _Bitbucket:_ left out until somebody needs it.

**Consequences.** The panel shows the last report, so what somebody does in the terminal appears after a refresh or the next turn. The list of sessions can show a pull request as open that was merged since.

A session that was cloned again starts its branch anew from the base if the branch was never pushed. A repository whose commit hook needs more than three minutes cannot be committed from here.

A GitLab token reaches every project of its owner, and a machine gets it as it is. An organization can turn tokens or the host off. Apps at GitHub that exist already need the permission for pull requests.
