# Working in repositories

A session can start in a repository at GitHub or GitLab. It is cloned into the machine before the agent's first turn, and the session gets a branch of its own. From there you see what changed, commit and push it, and open a pull request, without leaving the chat. `git fetch` and `git push` work for the whole session, also in the terminal.

| | GitHub | GitLab |
| --- | --- | --- |
| Connect | App of the organization, or an access token | Personal access token |
| What a machine can sign in to | The one repository with the App; with a token, what the token reaches | **Every project that the token reaches** |
| Your own server | GitHub Enterprise Server | GitLab Self-Managed |
| What it opens | Pull request | Merge request |

Bitbucket is not supported.

## For everybody

### Connect your account

Open **Settings → Git accounts**.

- **Connect GitHub** opens GitHub, where you authorize the App of your organization. You come back connected. The App reaches the repositories that it is installed on and that you can reach. If one is missing, use **Choose repositories for the App**; in an organization at GitHub, one of its owners may have to agree.
- **Use an access token** works without an App, unless your administrator has turned it off. Make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with a short life, choose the repositories, and give it "Contents: Read and write" and "Pull requests: Read and write", and "Commit statuses: Read-only" if you want to see how checks stand. Without the second, the agent can push, but nobody can open a pull request from here. A classic token with the scope `repo` works too. It reaches every repository of yours, so prefer the other.

For **GitLab** use an access token: make a [personal access token](https://gitlab.com/-/user_settings/personal_access_tokens) with the scopes `api` and `write_repository` and a short life. GitLab cannot limit it to a project, and a machine gets it as it is. If that is too much, use an account at GitLab that is only in the projects it needs.

**Check** tries an account at its host, without changing anything there: whether it is still accepted, how much it reaches, and which permission is missing, by the name that it has at the host. A new token is checked at once. **Replace token** takes another one of the same person: sessions that work with the account go on with it. The page shows when a token ends, and warns a week before.

Your sessions have the token of a GitHub account as `GITHUB_TOKEN`, for `gh`, private packages and scripts; [Connections](connections.md#github_token) says what it reaches and how to turn it off.

Only your own sessions use your account. Administrators see that you are connected, but no token, and cannot use it. **Never enter your password here**; the product does not ask for it.

When the page says **Connect again**, the host does not accept the account any more: a token expired, or you or the host took the access back. An account of the App that is not used for six months ends too.

### Start a session

Choose the repository when you start a session, with **Add repository** below the message, or in a webhook: search by name, or paste any address of one, also of a page inside it or for ssh. A public repository needs no account. The branch is the default one unless you choose another; a tag or a commit works too.

The transcript says what happens, with how far a longer clone is, and then: "Cloned: acme/web at main in 8 s." If it fails, it says why. Fix that, for example by installing the App on the repository, and choose **Clone again**, or send a message. The details of the session show the repository and the branch that the agent is on.

A new session can have up to ten repositories: after the first, **Add repository** is there again. They are cloned side by side, and the agent starts in the first and is told where the others are. If the first cannot be cloned, the turn fails; without one of the others it goes on, and you both are told. Webhooks start sessions with one.

**While a session is open** you can add a repository and remove one, under **Overview → Repositories** in its panel. **Add repository** is also available from the folder below the message. An added one is cloned at once if the machine runs, also while the agent works, and otherwise with the next message; the agent is told with the next message. From a removed one git gets nothing more, at once. Its files stay on the machine unless you choose to delete them too, which needs a running machine and an agent that is not working. If you remove the repository where the agent started, it goes on in the same directory.

By default git in a session signs in to the repositories that were chosen for it and to no other, whatever your account reaches. A setting (**Repositories that a session reaches**) can open everything that your account reaches. **Details** at the end of the **Overview** say which of the two counts.

- Commits have your name and the address of your account that hides the real one, unless a setting says otherwise.
- **Push what you want to keep.** When a machine is replaced, the repository is cloned again at the branch where you were. What was not pushed is lost.
- The clone leaves out the content of old versions. Git fetches it when a command needs it.
- Not possible yet: private submodules from other repositories, pushing changes to `.github/workflows`, and Git LFS with private files (not tested).

### What the agent can do by itself

The agent and the terminal start in the repository, with several in the first: `~/work/<name>`, or `<name>-2` when something else has that name on the machine. That holds for every harness, after a pause, and after a move to another provider.

**What the agent takes from a repository:** its instructions (`CLAUDE.md`, `AGENTS.md`) and skills. **What it does not:** settings that the repository has for the agent's own program, because they could send your login elsewhere or run commands. With Claude Code that is `.claude/settings.json` and `.claude/settings.local.json`: rules there that deny or ask still count, hooks, variables and rules that allow do not. The two files are away while the agent works, and back afterwards; git shows no change. With Codex nothing in `.codex` counts.

You can ask the agent to commit, push and open the pull request. `git push` signs in by itself. For the pull request there is a command under the name that agents know, `gh pr create` (`glab mr create` at GitLab), although neither program is installed and nothing is signed in on the machine. The pull request is opened with your account, and is the same one that you see in the panel. The command also shows how it stands. It cannot merge, comment, or set labels and reviewers.

### From a change to a pull request

A session with a git account works on a new branch, for example `yoke/1f0c9a3e-fix-the-login`, made from the branch that you chose. A public repository by address stays on the branch that was cloned, because nobody could push from there. If the agent makes a branch of its own there, its work can be committed; the button to push stays off and says that a git account is missing.

With several repositories, all of this is there for each of them.

The panel beside the chat has the tab **Changes**: the files that differ from the base branch, how many commits the branch is ahead or behind, and what is not committed or not pushed yet. It is looked up after each turn, and again when you ask for it. Choose a file to see its changes. While the machine sleeps, the list of the last turn is there. Binary files are only named, and long changes are cut.

- **Commit** takes everything that changed, new files too. The message starts as the title of the session. Hooks of the repository run, and what one says when it refuses is shown.
- **Push** sends the branch. It never replaces what is at the host.
- **Open pull request** (**merge request** at GitLab) goes from the branch of the session to its base branch, with your account. Title and description are filled in, and the description links to the session. It is a draft unless you choose otherwise. **The title, the description and the link are visible to everybody who can read the repository**; opening the link still needs access to the session.

The state of the pull request (draft, open, merged, closed, and its checks) is under **Overview** and **Changes** and in the list of sessions. It is asked for when somebody with the right to change the session opens it, after a turn and after a push. The host does not tell the product by itself, so the list can be behind.

The agent can commit and push itself if you ask it to; the section shows that too. The buttons wait while the agent works and while the machine is not running, and they never commit or push on the base branch. Only the owner of the session has them. Others who may read the session see the list of changes, but not what is in the files.

### Files, history and artifacts

**Overview**, **Files** and **Changes** are tabs of the panel beside the chat, which on a small screen is over it. The address says what it shows, so a file or a commit can be linked.

- **Files** has the tree of the workspace with the marks of git, a search by name, and the file with line numbers and colors. Markdown, images and PDF have a preview. What git ignores is hidden until you ask for it. Of a long file you see the beginning, and you can download the rest. A file can be mentioned in the message, and a terminal can be opened in its folder.
- **Changes** compares the files with the base branch or the last commit, one below the other or side by side.
- **Commits**, within **Changes**, lists the commits of a branch or of one file. Choose one to see its message and what it changed. It says how far a branch is pushed. When the machine sleeps or is gone, the branches and the commits that were not pushed are here as of the last turn.
- **Overview** has the pull requests and the **artifacts**: files that the agent put into the folder `outputs` or handed over by name. Copies of them are kept with the session.

Files, the comparison and the commits in full are read from the machine, so it has to run, and only the owner of the session has them. Artifacts, branches and the list of commits that were not pushed stay when the machine sleeps or is gone. An administrator can turn both off and set the sizes under **Rules and limits** (`workspace.*`).

A link in a message to a file on the machine opens it here, at its line if the link names one. A file in `outputs` opens as an artifact, also without the machine. For a file that is gone or outside of the workspace, a message says so.

### Disconnect

**Disconnect** deletes the stored credential. Your sessions keep their files and can no longer fetch or push. With the App, its access to your account also ends at GitHub, so every organization here that uses the same App needs a new connection. A pasted token keeps working at the host until you delete it there.

## For administrators

### Register a GitHub App

This is for GitHub only. You need one App for each installation, or one for each organization. Without an App, people can still paste tokens and use public addresses.

1. At GitHub open **Settings → Developer settings → GitHub Apps → New GitHub App**, in your own account or, better, in the organization that owns the repositories.
2. Enter these values and leave the others as they are:

| Field | Value |
| --- | --- |
| GitHub App name | Any, for example `Yoke Acme`. People see it when they authorize. |
| Homepage URL | The address of your installation |
| Callback URL | Hosted: `https://<your host>/oauth/git/callback`. Local: `http://127.0.0.1:5173/oauth/git/callback`. **Settings → Git accounts** shows the exact one to copy. |
| Expire user authorization tokens | **On** (the default). Tokens then end after eight hours and are renewed. |
| Request user authorization (OAuth) during installation | Off |
| Enable Device Flow | Off |
| Webhook → Active | **Off**. No webhook is needed. |
| Repository permissions → Contents | **Read and write**. "Read-only" if agents must not push. |
| Repository permissions → Pull requests | **Read and write**, to open pull requests from here |
| Repository permissions → Checks, Commit statuses | Read-only, to see how checks stand. Optional. |
| Repository permissions → Metadata | Read-only (GitHub sets it by itself) |
| Where can this GitHub App be installed? | "Any account" if people have repositories in several accounts or organizations, otherwise "Only on this account" |

3. After creating it, note the **Client ID** (starts with `Iv`; not the App ID) and the name in its address: `github.com/apps/<this>`.
4. Choose **Generate a new client secret** and copy it. A private key is not needed.
5. **Install App** on the account or organization, for all repositories or for some.

An App that was registered before pull requests could be opened from here needs the new permissions: add them in its settings at GitHub. Whoever installed it then has to accept them.

### Enter it

**For one organization:** Settings → Git accounts → GitHub App → **Enter an App**: name in the address, client ID, client secret. The secret is stored encrypted and never shown again.

**For the whole installation:** set these variables of the api and start it again. An organization's own App goes first.

```sh
YOKE_GITHUB_APP_SLUG=yoke-acme
YOKE_GITHUB_APP_CLIENT_ID=Iv23…
YOKE_GITHUB_APP_CLIENT_SECRET=…
```

- Local stack: in `.env` next to `compose.yaml`.
- Hosted: in `/var/lib/yoke/hosted.env`, then `sudo yoke-hosted up -d api` ([hosted.md](../development/hosted.md#settings-of-the-installation)).
- GitHub Enterprise Server: also `YOKE_GITHUB_URL=https://github.example.com`, and `YOKE_GITHUB_API_URL` if its API is not at `/api/v3` there. Machines must reach that address too. This was tested only against the fake host of the tests.

### GitLab

People can paste a token at once; there is nothing to register. For a GitLab of your own set `YOKE_GITLAB_URL=https://gitlab.example.com` for the api, and `YOKE_GITLAB_API_URL` if the api reaches it at another address than `/api/v4` there. An installation has one GitLab: gitlab.com or yours. Machines must reach it too.

### Changing the App

Entering another client ID, or removing the App, disconnects everybody who connected with the one before. A new client secret for the same App does not.

### Rules

Under **Settings → Rules and limits → Repositories**, each with a lock:

| Setting | Effect |
| --- | --- |
| Git hosts | GitHub and GitLab. Take both away to turn repositories off |
| Personal access tokens | Off: only the App, so no GitLab |
| Public repositories by address | Off: only repositories of connected accounts |
| Owners of repositories | For example `github/acme`, or `gitlab/group` with the groups in it. Empty: all. |
| Repositories that a session reaches | Only the chosen ones (default), or all that the git account reaches |
| A branch for each session | Off: sessions work on the branch they were started with, and the product does not commit or push there |
| Names of branches | `yoke/{id}-{title}`. `{id}` is a short id of the session and has to be there |
| Name in commits, Email address in commits | Instead of those of the git account |
| Pull requests as drafts | On: a pull request starts as a draft |

The first five count at once, for running sessions too: the next time git signs in, it is refused. Files that are in a machine stay there. A repository that is already cloned by a public address needs no sign-in, so there the rule counts from the next clone.

The audit log has every connection (`git_account.connect`, `git_account.disconnect`), changes of the App, each credential that a machine got (`git_credential.issue`), and what people did from here: `repository.commit`, `repository.push`, `repository.pull_request`. It never has a token. Commits and pushes of the agent are in the conversation, not in the audit log.
