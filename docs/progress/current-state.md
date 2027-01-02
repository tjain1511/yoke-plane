# Current state

_Last updated: 2027-01-02. One section says how the product is now. The evidence log below it keeps what was measured, and when._

## Flows of the newest features in tests (2027-01-02)

What a person does with compacting, deleting, renaming a connector, notes on providers, ports, values on the machine and the servers of plugins is tested from start to end, with the scripted harness and the local provider: three scenarios (`compaction`, `sessions-delete`, `connectors-rename`), steps in the browser walk-through (`e2e/gallery/recent-features.mjs`) and eight demo pages (`e2e/gallery/recent-pages.mjs`). Each scenario and each group of steps was seen to fail with a fault in the product. Not covered: the same with real providers and models, and a harness that takes no instructions for compacting, which only the tests of the api and the web app refuse, since a stack with only the scripted harness has none.

## Checks in CI (2027-01-02)

Every test runs in CI or is listed as needing an account, and CI fails when one skips itself ([testing.md](../development/testing.md#checks-in-github-actions)). New: a guard for the order of migrations and an upgrade test with rows, a job with the real Claude Code, Codex and Antigravity and a stand-in for the model, a map that reaches every scenario, and a plan that the base branch's copy can only enlarge. Verified in GitHub Actions: each guard fails on a deliberate violation (a migration with a low number, one that was changed, a test that no job runs, `.only`, a Dex that is not there, a plan that was made smaller), and the full set is green. The job with the real CLIs has 156 tests and takes 5 to 6 minutes beside the others, so the whole takes 8 minutes as before (run 53338443912). Not verified: a pull request, and the first run on `develop`. Limitations: GitHub runs the workflow of the branch, so only a branch protection would keep a change from leaving out a job; the base images and the Debian packages beside the CLIs are pinned by tag and by release, not by digest. Next: M25-02 to M25-04.

## Servers of plugins (2027-01-02)

A plugin brings the MCP servers it needs, and nobody can take one away while the plugin is there ([decision 0058](../architecture/decisions/0058-servers-of-plugins.md), [guide](../product/plugins.md#its-mcp-servers-stay-with-it)). Connectors for servers with an address are added with the plugin, or one for the same address is used. The panel, the choosers and the page of the plugin say what is not ready. Verified with tests of the domain, the database, the api, the gateway and the web app, a test of what each of the three adapters tells its CLI, and the real CLIs without a network and with a stand-in for the model, for programs on the machine. Not verified: the hosted installation (`HOSTED_STEPS=plugin-remote` is adapted and did not run), a sign-in at a real server, and a real screen reader. Limitations: plugins from before get their connectors when they are enabled or updated again; an address with `${…}` still needs a connector of its own; programs on the machine have no rules for single tools.

## Demo tooling checkpoint (2027-01-02)

[Demo tooling](../../demo/README.md) is isolated from the product dependencies. Playwright captured two staged checkout conversations in Podman. Remotion rendered a silent 14-second preview on arm64 Linux. The model and compute labels describe fixtures. No live calls were made. Full CI passed on `f0e450a2` (run 53262958668). The full-screen revision captures 3840×2160 browser frames directly and exports at 60 fps. Only the sidebar captions move. Verified the 840-frame MP4 and compared decoded text from both chats against the captures. Full CI passed on `c39dcbf5` (run 53264588891). A separate local Explainroo project used the same stills for a 30.9-second narrated 4K60 cut and passed its verification. Generated media stays outside Git.

## Connections on the whole machine (2027-01-02)

The values of a session's connections are on its whole machine, for terminals, SSH, editors and background processes, and `GITHUB_TOKEN` comes from the GitHub connection of its owner ([decision 0057](../architecture/decisions/0057-values-on-the-whole-machine.md), [guide](../product/connections.md#where-the-values-are)). `secrets.availability` and `git.machineToken` turn it back. Verified offline: the api and gate 3, the runtime with real `bash`, `zsh`, `sh` and `git`, the wait before a pause, the web app, and scenarios over SSH and in a terminal without a turn. Not verified: real AWS and GitHub accounts, `gh` and a private package, an editor over SSH, the shells and memory file systems of machines at Daytona, AWS EC2 and Railway, and what a snapshot with memory contains. Limitations: a program that runs keeps the values it started with, except keys for AWS through the profile and git; `dash` and `busybox` read the values only when they start; a machine from before needs a successor. Next: try it at the three providers after a deployment.

## Tests that do not depend on luck (2027-01-02)

The known causes of intermittent failures are gone: people and ports that tests shared, a deadlock of `truncate` with an api that still worked, credentials that lived for a second, and waits that were too short on a busy computer. Scenarios that repeated what an integration test proves are deleted. The rules that came out of it are in [testing.md](../development/testing.md#rules). For this `YOKE_SSH_PORT` may be 0, which lets the system choose. Limitation: some tests still hold the product to limits in seconds, such as the cut of an access, so a computer that is far too busy can fail them.

## Deleting sessions (2027-01-02)

People delete one session or many for good, from the menu of a session, from **Select** in All sessions, or through the API ([decision 0056](../architecture/decisions/0056-deleting-sessions.md)). The machine goes first, then the content; usage and the audit log stay. Verified with tests of the database, the api and the worker on the fake provider, with one that fails, and with component tests. Not verified: a deletion on a hosted installation, and with Daytona, AWS EC2 or Railway. Next: a retention setting could use the same job.

## Ports follow their servers (2027-01-02)

A port that was opened for a server on the machine leaves the list when the server is gone for 30 seconds, and keeps its address and visibility when it is back before ([decision 0038](../architecture/decisions/0038-ports-in-one-click.md), points 7 to 11). A port opened by its number stays and says "Not listening". A public one becomes private, and nothing is listed for a machine that does not run. It works with runtimes that are running already, since only the api and the web app changed. Verified with tests of the domain, the api, the runtime and the web app, and with a scenario on the local provider. Not verified: the hosted installation, and a pause at Daytona, AWS EC2 or Railway. Limitation: services of the machine's own system are not reported, so their ports can say "Not listening" although they answer.

## Notes on compute providers (2027-01-02)

A provider profile can have a note of up to 200 characters that says what it is good for. It stands below the name wherever somebody chooses a provider, with the size of the machines and the region from the configuration ([how](../development/setup.md#provider-profiles), [API](../architecture/api.md#describe-a-provider-profile)). Changing it makes no version. Verified with tests and the demo pages, also at 360 pixels. Not verified: the hosted installation and a real screen reader. Limitations: an EC2 profile shows its instance type without processors and memory, and an option that cannot be chosen shows why instead of its note in a new session and when moving.

## State of the product (2027-01-01)

The product works end to end: a person signs in, starts a session with Claude Code, Codex or Antigravity on a machine at Daytona, AWS EC2 or Railway, works with it in the browser, and the machine is paused and destroyed on the platform's clocks. Offline the same runs with a scripted harness and the local provider.

- **Branch:** everything below is merged to `develop`, which is pushed and is the default branch. `master` has only the initial brief.
- **Checks:** GitHub Actions passed on `develop` at `0c03fe17` (run 53139860597). [testing.md](../development/testing.md#checks-in-github-actions) says what runs when.
- **Hosted:** one installation on an EC2 instance, where the checks with real providers below ran ([hosted.md](../development/hosted.md)). It can be behind `develop`.

### What exists

| Area | What | More |
| --- | --- | --- |
| Conversation | Streaming, approvals, stopping, images, Markdown, models, effort and modes, commands, clearing and compacting the conversation, subagents and background commands while messages go on | [Decision 0051](../architecture/decisions/0051-background-work.md) |
| Session panel | Overview, Files, Changes and Access; previews; artifacts that stay after the machine | [session-panel.md](../product/session-panel.md), [previews.md](../product/previews.md) |
| Machines | Pause, wake, expiry, moving to another provider, going on with the retained messages | [session-lifecycle.md](../architecture/session-lifecycle.md) |
| Ways to a machine | Terminals, pages of ports, SSH, SFTP, VS Code, a desktop with a browser shared with the agent | [setup.md](../development/setup.md#terminals-and-ports) |
| Repositories | GitHub and GitLab, up to ten in a session, a branch of its own, commit, push, pull request, `gh` and `glab` for the agent | [git.md](../product/git.md) |
| What agents can use | Connectors with rules for each tool, connectors that the harness connects to, MCP servers added on the machine, skills, plugins, connections to AWS, Vault and private networks | [setup.md](../development/setup.md#connectors), [harness-connectors.md](../product/harness-connectors.md), [machine-servers.md](../product/machine-servers.md), [skills.md](../product/skills.md), [plugins.md](../product/plugins.md), [connections.md](../product/connections.md) |
| Accounts and cost | Personal and shared harness accounts, pools, limits of plans, tokens and cost, budgets | [harness-accounts.md](../product/harness-accounts.md), [api.md](../product/api.md) |
| Governance | Roles, settings in five scopes with locks, preview and rollback, quotas, audit log | [security.md](../architecture/security.md) |
| Automation | API tokens, webhooks, events, an MCP endpoint for sessions | [api.md](../product/api.md) |
| Operating it | Hosted stack with Google sign-in, metrics, rollout gates | [hosted.md](../development/hosted.md), [operations.md](../development/operations.md), [rollout-gates.md](../development/rollout-gates.md) |

### Where it ran with real harnesses

Turns of real models, through the hosted installation with stored subscriptions.

| | Daytona | AWS EC2 | Railway |
| --- | --- | --- | --- |
| Claude Code | yes | yes | yes |
| Codex | yes | **never** | yes |
| Antigravity | yes | yes | **never** |

Most features were tried at Daytona only. At EC2 and Railway these were: turns with files and approvals, pausing and going on (Railway starts a new machine instead), a terminal, a port, and the desktop with its browser; at EC2 also a private repository, a connector, Vault and a private network.

### Not verified with the real thing

- A push, a pull request and everything of GitLab; a GitHub App. Reading at GitHub with a fine-grained token works.
- API keys of harness vendors, and with them cost against an invoice, budgets and pools of accounts.
- A sign-in of a connector (OAuth) at a real provider. Discovery and registration met two real servers.
- A connector that the harness connects to: seen with the real Claude Code, Codex and Antigravity, and a stand-in server and model. No sign-in at a real server that admits only official clients yet.
- MCP servers that somebody added to Codex on the machine, and those of a repository for Codex: tried with the real CLI, and a stand-in server and model, not on the installation.
- AWS roles and the Identity Center. Vault and private networks ran for real.
- Somebody signing in with a Google account. It was checked up to Google's own page.
- VS Code on a person's own computer. VS Code for Linux in a container opened a session.
- A real phone, Safari and Firefox as the browser of a person, a screen reader.
- Corrections that have tests and were not seen on the hosted installation: what a **Stop all** and a stop of Antigravity say, `agent-browser` letting go between turns ([evidence](#2027-01-02--six-findings-of-the-hosted-checks)), and questions to a machine in the moment of waking, which wait for a deployment.

What each task still lacks is in [tasks.md](tasks.md).

## How to resume

1. Read `AGENTS.md`, then [the overview](../architecture/overview.md).
2. Open [tasks.md](tasks.md) and take the first `todo` whose dependencies are `done`. The [roadmap](../product/roadmap.md#next) says what matters most.
3. Look at [blockers.md](blockers.md) for decisions taken by default.

## Known limitations

### Sessions and harnesses

- Codex takes no instructions for compacting, gives no summary and does not say what it cost: such a turn has no tokens, and an automatic one inside of another turn is missing in its count.
- The marker of a compaction of Antigravity comes from the CLI's own record, which is no documented interface. Without it the conversation is compacted and nothing says so.
- While only background work runs, `/compact` waits until that is over. Other messages do not.
- Nothing shows how full the context is. The marker of a compaction has the sizes that the harness says.
- A session keeps its harness account. Once that is removed, its turns fail and the conversation needs a new session.
- The pinned summary keeps the start of requests only. A fact in a later line, or only in an answer, is lost once its message no longer fits.
- A session gets no files back when its machine expires or is replaced: only what was pushed or kept as an artifact stays.
- Streamed text stays in the event log after its message is complete, so a snapshot holds finished answers twice. Dropping it would lose the text of failed and stopped turns.
- A command that an agent detaches itself, with `&` or `nohup`, is only shown as a process of the machine: no harness reports it. `gpt-6-luna` did that by itself when it was asked for something "in the background".
- Stop of Antigravity ends everything it runs. The other two end the main agent alone.
- **A forgotten background command keeps its machine awake** until the longest life of the machine, whatever the idle time is: its turn stays open. Claude Code ends such a command after 30 minutes and tells its model, which may start it again by itself, then for two hours. Codex and Antigravity had no limit within an hour. **Stop all** ends it. In sessions from before 2027-01-02 the page then asks to send a message again that was answered.
- "Send now" gives `gpt-6-luna` the message at once, but it chose to wait again for the command it ran, and in six of six tries it then answered the first request only. Codex does its part: it breaks off the wait and asks the model again with the message last (seen 2027-01-02 with the real CLI and a stand-in for the model).
- `gpt-6-luna` sometimes declines to start long commands or agents. Asked a second time it does.
- Antigravity: the list of models is the same for every login, and one may offer less: then the turn fails and names what the login has. Only Helium and Hydrogen ran with a real login (decision 0033). One stored login was used from servers; what Google does with that over time is not known.
- Commands that Codex runs on Daytona do not find `node` and `codex` by name (seen 2026-12-30): it runs them with `/bin/sh -lc`, and a login shell takes the `PATH` of the image. They are in `/opt/yoke/harness/bin` and `/opt/yoke/node-<version>/bin`. Not looked at since.
- The sign-in service reads the words that `agy` 1.6.6 prints. A new version has to be tried first (`packages/harness-adapters/README.md`).
- If a runtime process crashes, its undelivered events are lost; the turn is then failed as `machine_lost` by the reconciler.
- An api outage longer than `YOKE_RUNTIME_SILENCE_SECONDS` (60 s) while the worker stays up looks like silent runtimes, so all running machines are given up. Sessions continue on new machines, but running turns fail.
- A resume token lasts 24 hours at most. A runtime that stays connected or paused for longer cannot reconnect, and its machine is then given up.
- After a pause the runtime connects again because its clocks jumped by more than two seconds. A shorter pause, or a machine whose clocks stand still, would again take 15 s to notice; neither was seen.
- The secrets that the runtime masks are a backstop: values under 6 characters and values split across streamed pieces are missed. The protection is that secrets never go to logs or events.

### Connectors, plugins, skills and connections

- Plugins: a hook is not a security control, because a call goes on when the hook breaks or takes too long. Hooks and servers can read what the agent can read, also the login that Codex keeps in a file during a turn. A plugin cannot be renamed or change its scope, and older versions cannot be restored. The model that a subagent names is not used. An older runtime runs turns without plugins.
- MCP servers added on the machine: with Claude Code, Codex and Antigravity. They end with the machine, and a machine that ran before this was installed needs a new one. One that does not answer can delay a turn by up to 30 seconds ([decision 0053](../architecture/decisions/0053-mcp-servers-of-the-harness.md)).
- Skills: a skill cannot be renamed or change its scope. An import is only refreshed by hand. Skills that a repository has itself are found by the CLIs and not shown in the app. Sessions that webhooks start have those that are on by default.
- OAuth: servers without RFC 9728 metadata or PKCE S256 are refused, and one that registers only clients it knows needs a client ID by hand. A lost answer to a token refresh means signing in again.
- Connections: a Vault token that was entered is not renewed. AWS does not say when a login ends that renews itself, so nothing warns before. A source that does not answer delays each turn by up to ten seconds. Whatever runs in the machine during a turn can read the values.
- Claude Code and Codex kept a question of the gateway open for 330 s; longer was not tried, though the limit is set to a week. Antigravity did so for more than 200 s. When the gateway does not answer, a turn of Antigravity starts 30 s late and without connectors.
- A CLI reads the address of the gateway, with the token of the turn, from a file that the agent can read during the turn. If the runtime is killed, the file stays until the next turn or the end of the machine. The token works only while its turn runs.
- The gateway does not offer a tool that the policy denies, so a real agent says that the tool is not available, not that somebody denied it.
- The gateway speaks MCP up to 2025-11-25. Claude Code asks for 2026-07-28 first and is refused with 400, as the protocol prescribes, once in each turn. Reproduced offline with both real CLIs and a stand-in model. Speaking 2026-07-28 needs a newer SDK and `subscriptions/listen` in place of the GET stream; nothing needs it yet.
- Connectors from cloud machines: tried with public servers without sign-in, with all three harnesses on Daytona and with Claude Code on EC2. Not on Railway, and not with a credential.
- Renaming a connector changes what people see. The short name in front of its tools stays, so an agent does not know the new name ([decision 0012](../architecture/decisions/0012-connector-gateway.md#amendment-of-2027-01-02-two-names-and-only-one-of-them-changes)).
- Turning `connector.allowPersonal` off leaves personal connectors in the sessions that already have them.
- The approval timeout of a session is fixed when the session is created; sessions from before settings were stored use the default (3600 s) for connector approvals.

### Repositories

- **A machine gets a pasted GitHub token as it is**, so a program in it can use the token for every repository that it reaches, whatever `git.repositoryAccess` says (M13-10). Tokens of a GitHub App are limited to the repository, and work for up to 8 hours after the session unless the account is disconnected.
- Submodules from other private repositories, private files in Git LFS and pushing changes of `.github/workflows` are not covered. A partial clone needs the credential for old content, so commands about the history can fail once an account is disconnected.
- A session with a public repository by address offers **Push** once the agent has made a branch of its own, although no git account is there to push with; by its code the api refuses that, which was not tried.
- Webhooks start sessions with one repository.

### Ways to a machine

- The person at a terminal is the same user as the agent and can read what it can. With several api processes each needs `YOKE_API_INSTANCE_URL`. A terminal does not come back when the api restarts.
- Smooth terminals (M7-08): measured on one laptop with an added delay and on Daytona from one place, never with packet loss, on a real phone, or on EC2 and Railway. Prediction covers typing, Backspace and the arrows inside a line; the first key at a new prompt, history, completion and editors take the real time.
- A one-time SSH name works from anywhere until its grant ends (8 hours by default, decision 0039). The SSH endpoint has no limit per address.
- Pages of ports share the certificate limit of the default address of an installation. A domain of its own avoids that.
- The browser of the desktop is Chromium or Chrome on new machines. Machines that have Firefox keep it until they are replaced, and that one still says that it is automated, so a site can refuse a sign-in. The same goes for a machine whose kernel does not allow Chromium's sandbox. At EC2 a pause shuts the machine down, and the browser is not asked first: a sign-in of its last 30 seconds can be lost.
- What ends a process, removes an MCP server or keeps an artifact in the first moment after a machine woke can go over the connection from before the pause. Then it ends after 20 seconds with an error and has to be done again. It is not repeated by itself, because it could happen twice. Known from the code, not seen.
- A session that ends while its desktop is open asks for the machine once more, which is refused and only seen in the console. A letter typed right after the first click into a new window of the desktop can be lost.
- A path in inline code, without a link, is not clickable in a message.
- If the api stops between a revocation and its audit entry, the log has `access.revoked` without `access.ended` (decision 0018).

### Providers

- EC2: starting the runtime again after a resume worked on a live instance once; the provider's own resume must finish within `YOKE_BOOT_TIMEOUT_SECONDS` (120, and 300 on the hosted stack), which may be short for EC2. A worker that dies during a bootstrap leaves port 22 open to its own address until the job is repeated or the machine is destroyed. Machines need a public address. Removing an old secrets key locks the platform out of machines made with it. A stopped or hung machine is not ended by its own timer; the reconciler is the only cleanup.
- Railway: the token of the runtime passes through Railway's exec gateway. Only API calls restart its idle timer, not work inside the machine.
- Railway cannot pause: an idle session gets a new machine with its conversation, and its files are gone.
- Private networks work at EC2 only.
- The size in the details of a session is what the provider gave, not what is free. Sessions keep the version of the provider profile that they were created with, so a new size does not reach them, also not with a new machine.
- The reconciler keeps provider credentials in memory for `YOKE_CREDENTIAL_CACHE_SECONDS` (300) and audits its use of each at most once an hour. The hour is counted by each worker process, so a restart writes one more entry.
- Cleanup: an orphan in a location that only an older version of a provider profile names may be missed; a revoked provider credential blocks destroying and only raises an alert; destroying can lag a provider's recovery by up to 10 minutes.

### Cost, limits and automation

- Costs are list prices, never compared with an invoice: there is no API key. Discounts, taxes, tiers for long prompts (Haiku 5.5 has no price for that reason) and the paid extra use of a Claude plan are not in them. A turn without a final report counts with what its harness said on the way, which for Claude Code follows the documentation of the Messages API and was not seen with the real CLI. Turns from before tokens were recorded are not counted.
- A budget for money can be overshot by the turns that run when it is used up, and leaves out turns without a price. A turn that the worker ends counts, but the warning comes with the next turn.
- Live limits of Codex: its access token is not renewed, so live numbers end when it runs out, until the login is replaced. For Claude Code limits are as old as the last turn. Claude Code names no plan, and the weekly limit of a single model only when it is nearly used up. Those of Antigravity are as old as its last turn where the sign-in service does not run.
- An account of a pool rests after errors with the words that vendors document. An error in other words lets it go on.
- Outbound events are in order for a session only as far as nothing has to be sent again. Receivers must sort by `createdAt` if they care.
- GitHub's signature covers no time. A repeated GitHub delivery is recognised by its content for 30 days, and not after that.
- Event subscriptions have no change of secret. Make a new one and remove the old one.

### Operating it

- The hosted stack is one machine without a replica. A reboot, a renewed certificate and an upgrade while a turn runs were not tried. Its logs show the address of its own network instead of the caller's.
- People without a Google account can only be added to it through `YOKE_MEMBER_EMAILS`, with one shared password. No invitation email is sent; an invitation expires after `invitation.lifetimeDays` (14).
- Old conversations stay until somebody deletes them: there is no retention setting. An organization cannot require a sign-in provider of its own.
- Changes of platform settings are in the platform's settings history, not in `audit_log`, which needs an organization. Refused attempts are only logged.
- `audit_log.organization_id` is required, so events with no organization (a failed sign-in) cannot be recorded yet.
- The rollout gates ran with the local provider and the scripted harness only. No Prometheus has read `/metrics`, and the alert thresholds are untested suggestions.
- In one CI run of 2027-01-01 the gateway's integration tests all passed and then did not shut down within 30 seconds. Six runs of the same file did not repeat it, and the cause is not known.
- The forwarding of `/hooks/` and `/mcp/` is checked with the production nginx configuration on the plain nginx image (`web-nginx` in the e2e stack), not with the built web image.
- The repository has no licence file.

## Evidence log

Newest first. Commits and runs are those of the time. Everything ran at Daytona unless it says otherwise, and every session was ended with its machine destroyed.

### 2027-01-02 · Compacting a conversation

Before this, all three CLIs compacted by themselves and nobody saw it. `/compact` worked in Claude Code only, without a trace; the models of Codex and Antigravity got it as words. In containers, not on the hosted installation, and not in CI:

| | Claude Code 2.1.358 | Codex 0.179.0 | Antigravity |
| --- | --- | --- | --- |
| On request, stand-in model (`compaction.live.test.ts`) | passes, with instructions and summary | passes | passes with 1.6.6 and 1.6.7, with instructions and summary |
| By itself at a full context, stand-in model that says so | passes | passes | passes with 1.6.6 and 1.6.7 |
| On request, real model and stored login (`harnesses.live.test.ts`): a word is still known | passes, 14,778 to 3,092 tokens | passes, 9,478 to 12,015 tokens: short conversations get longer. No usage said | passes with 1.6.7 |

A full context with a real model was not tried: it costs up to a million tokens.

### 2027-01-02 · The size of machines

Live tests of the adapters, with one machine each that was destroyed afterwards (`gives a machine the most that the … allows`):

| | Daytona | Railway |
| --- | --- | --- |
| Asked for | The most cores, memory and disk that the account's limits name, with one core and 2 GiB guaranteed | The most CPU and memory that the plan names |
| The machine had | Twice the cores as processors, the disk, and a program that held three quarters of the memory | The processors, and the memory as the limit of its control group |
| Memory shown at the start | About 3 GiB, more as it was used | About 1 GB, more as it was used |
| Time until it ran | 3.8 s, as with the default size | 3.9 s |
| One step above the limit | Refused, with the limit in the message | Refused, with the limit in the message |

EC2 was not run: no instance of another type was started. The session page was tested with invented data only.

### 2027-01-02 · Lists, waking and the time limit, hosted

On the hosted installation at `47babe4`, at Daytona with Claude Code and Haiku 5.5. The names are steps of `e2e/hosted-live.sh`.

| Step | Result |
| --- | --- |
| `list-actions`: the menu of a row in **All sessions** and in the sidebar, two runs | Passes. Paused after 5 to 6 s, awake after 3 to 4 s, a new machine after 20 to 23 s and a question |
| `wake-race`: **Terminal** and **Desktop** in the first moment in which the machine runs, four times each, two runs | Passes, 16 of 16. A terminal after 1.4 s, a desktop with its first picture after 1.7 to 2.2 s |
| `desktop-wake`: a click that wakes the paused machine | Passes. A terminal after 4.5 s, a desktop after 4.9 s |
| `time-limit`: a machine with a life of 7 minutes and a command in the background | Passes: "The machine reached its time limit. What the agent had left running ended with it." Nothing asks for the message again |

One answer 422 in the console, in the second run of `wake-race`. The page had asked for the processes of the machine 0.2 s before its runtime connected anew. Such a question is now asked again over the new connection, as one for a terminal is. That has a test that failed before, and is not deployed.

### 2027-01-02 · Six findings of the hosted checks

Corrected with a test that failed before, except where it says otherwise. The first two were then seen on the hosted installation, at Daytona with Claude Code; the others were not.

| Finding | Cause | Now |
| --- | --- | --- |
| A terminal right after waking said "The machine could not be reached" | The machine counted as running while the api still held the connection of before the pause. The request went into it once, and was lost with it | Asked for again when the machine connects anew, within 30 s. Found in the code and reproduced in the integration tests, not seen at a provider |
| "Ended with the machine" asked to send an answered message again | A turn that only waited for background work ended like one at work | It says that what was left running ended |
| "Send now" with Codex: answered the first request only | The model. With the real CLI 0.179.0 and a stand-in for the model, a message broke off all three ways to wait within 0.2 s, and the model was asked again with the message last | No change in the product. A test of the real CLI holds it (`background.live.test.ts`, not in CI) |
| **Stop all** with Antigravity: a subagent "finished" with "Waiting for the command to finish." | Its command was stopped first, and the platform ended the waiting subagent as done | Stopped, without a result. Also with the real CLI 1.6.6 and a stand-in for the model |
| One answer 422 as **Stop all** finished | Two ways to it were found, and the recording does not say which one it was: the page asks for the last lines of a command whose turn has just ended, and ends a process that has just ended | Both are answered |
| `agent-browser` typed between turns stayed attached | Only the end of a turn or **Take control** detached it | It lets go about 60 s after the last command. With real Chromium on Debian (arm64), `e2e/desktop-browser.sh`: a command of 70 s was left alone, and nothing was attached 55 s after it |

### 2027-01-02 · Tests that failed now and then

Among the last 200 runs in GitHub Actions. Each repaired test then ran 50 times or more on a runner there, two to five at once (runs 53175759238 and 53184224861). All component tests of the web app passed 24 times, three at once.

| Test | Failed | Cause | Repaired in |
| --- | --- | --- | --- |
| A terminal and a page of a port: when it was connected | 4 | The browser could use access before the audit log had it | the product |
| The gateway file, which hung at its end | 2 | Shutdown waited without a limit for a connection that never sent a request | the product |
| A one-time SSH name after names were off | only under load | A refused name was good again when names came back soon | the product |
| The idle clock of a machine | only under load | Five missed checks of 50 ms ended the terminal | the product, a limit of its own |
| SSH keys | 1 | One key of about 280 from ssh2 cannot be read | the test |
| "You signed in" after a vendor sign-in | 1 | The text is there twice for a moment | the test |
| The distance of a machine | seen on a computer | A fixed wait against a measured time | the test |
| The first test of a file that opens pages | seen on a computer | The code of the page was loaded while the test waited | the test |
| Undo after archiving, in the sidebar | 4 of 24 under load | Clicked before the message could be clicked | the test |

### 2027-01-02 · The delay on the way to a machine

Measured on the hosted installation before the change, with machines made for it and no turn. Medians in ms; in brackets the 95th percentile. All parts and reasons are in [decision 0055](../architecture/decisions/0055-delay-on-the-way-to-a-machine.md).

| | Before | After |
| --- | --- | --- |
| Echo of a key, EC2 in the region of the server | 48 (100) | not measured; the distance is the same |
| Echo of a key, Daytona without a fixed region, twice | 174 (200), 160 (164) | a new profile starts in the nearest region: 161 (165) in Frankfurt |
| Echo of a key, Railway without a region | 255 (403) | a new profile starts in the nearest region: 121 (126) in Singapore |
| Keys shown at once in a shell 44 ms away | 303 of 324 | 307 of 324, and no longer dimmed |
| 170 KiB after two seconds of silence, 124 ms away (container with an added delay) | 501 | 127 |
| A full screen of text, 80 to 200 ms away | 223 KiB | 169 KiB |

**Not verified:** the change on the hosted installation, which needs a deployment; the setting of TCP on real machines; pictures of a busy desktop over the real way.

### 2027-01-01 · MCP servers and connectors of Codex

Codex 0.179.0 with a stand-in model and stand-in MCP servers, in a container (`codex-servers.live.test.ts`, and `server-sign-ins.live.test.ts` through the proxy of the sign-in service). A server added with `codex mcp add` in a terminal was used in the next turn, and a sign-in made there was renewed in a turn and given back. A server of `.codex/config.toml` was not started in any mode until it was enabled, and was offered again after it changed. A connector that Codex connects to followed allow, ask and deny in Plan, Ask and Auto; the file with credentials that Codex had in the turn held no refresh token, and a turn went on with a new access after the server had refused the old one. With the approval policy `never` Codex called MCP tools unasked, so the adapter does not use it with such a connector. At a server that registers nobody it signed in and renewed with a client ID of one's own, with and without a secret. These tests do not run in CI; those of reading the definitions and of lending sign-ins do. Not tried on the hosted installation, nor with a real model or a real server.

### 2027-01-01 · MCP servers and connectors of Antigravity

The real CLI 1.6.6 with a stand-in model and a stand-in MCP server, in a container (`antigravity-servers.live.test.ts`, 15 tests, not in CI): a server added with `agy mcp add` was used in the next turn after the question, without the login in its environment, and the one of a repository only after it was agreed to. A sign-in on the screen `/mcp` was used and renewed by turn and terminal from one file. The sign-in service signed in, renewed and listed tools through its proxy. Rules of a connector held in Plan, Ask and Auto, also for a tool that the agent calls directly. An access that the server refused was replaced before the turn; one that ended during it was not, and the chat said so. Not tried: a real MCP server, a real login of Google, the hosted installation. [0053](../architecture/decisions/0053-mcp-servers-of-the-harness.md#amendment-of-2027-01-01-antigravity) has the differences to Claude Code.

### 2027-01-01 · What was promised, with real models

On the hosted installation at `08f6dc4`, with Haiku 5.5, `gpt-6-luna` and Gemini 4 Hydrogen, at Daytona unless it says otherwise. The names are steps of `e2e/hosted-live.sh`.

| | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Three messages beside a subagent and a command, questions, **Stop all** (`background-messages`) | passes | passes | passes, with one answer 422 in the console, not explained |
| "Send now" | answered after 2.4 s; it was 50 s | with the agent after 1.1 s, not answered | answered after 11.4 s, after the running step |
| Panel, output, subagent, stop, what was left behind (`background`) | passes | passes | passes |
| A forgotten server, idle time 60 s, longest life one hour | awake; ended by the CLI after 30 minutes, started again by the model | awake | awake |
| `/clear`: the fact is unknown, the file is there (`clear`) | passes | passes | passes |
| A connector set to Ask, in Auto (`connector-rules`) | passes | passes | passes |
| A connection that cannot be used (`connection-refused`) | passes | passes | passes |
| A repository with settings, hooks and servers (`repository-settings`) | not used, back afterwards | not used, not offered | not used, its server offered |
| Pause, then **Terminal** and **Desktop** (`desktop-wake`) | 8 s, 9 s; at EC2 26 s, 77 s | 9 s, 12 s | 10 s, 12 s |
| A new machine after the end of one (`machine-again`) | passes, also at EC2 | not run | not run |
| The panel (`panel-tour`) | passes, also at EC2 | passes | passes |
| Files, commits, outputs, previews (`files-view`, `history-view`, `outputs-view`, `previews-view`) | passes | not run | not run |
| First use of the browser | asked a person after 94 s | at Railway it waited 89 s and went on; `ask-person` only when told | asked a person after 113 s |

Also `machine-servers` passed again. In All sessions (`sessions-list`), pinning, renaming, archiving two at once and ending one passed.

**Found and fixed after this run:** **Pause machine** in the lists said that the machine was pausing and asked nothing of the server; waking and starting there had the same fault. After a stop of Antigravity one of its commands was called "Stopped by the agent".

**Runs that did not count:** in three, Codex declined to start the background work; in two at the first use of the browser, one at Railway, it ended without asking for a person. The steps now ask again in the first case.

### 2027-01-01 · Settings that a repository has for Claude Code and Codex

With the real CLIs 2.1.358 and 0.179.0, stand-ins for the model and made-up logins: a repository could have the login of Claude Code sent to an address of its choice, the subscription token too, in Plan, Ask and Auto, and could run commands; with Codex it started servers in Auto. This was so since the first version of each adapter. Now neither happens. 31 tests with the real CLIs pass; of the 28 for these two, 23 fail with the adapters as they were, and the other five hold what was right before. They do not run in CI; the tests of the files that are away, of the flags and of the list of keys do. [0054](../architecture/decisions/0054-settings-of-a-repository.md) has the rule, the list and the limits.

### 2027-01-01 · Programs that a repository names for Antigravity

With the real CLI 1.6.7 and a stand-in for the model, a cloned repository started MCP servers, hooks and plugins in Plan, Ask and Auto, without a question. This was so since the first version with Antigravity. Now none of them starts: 18 tests with the real CLI pass, and all 18 fail with the fix taken out. They do not run in CI; the tests of taking the files away and bringing them back do. [0034](../architecture/decisions/0034-antigravity-over-acp.md#amendment-of-2027-01-01-what-a-repository-names) has the ways, the fix and its limits.

### 2027-01-01 · OAuth applications for connectors of the harness

Claude Code 2.1.358 with a stand-in server that registers nobody: signed in with a public client and with one that has a secret, renewed twice, used in a turn, and kept from a machine together with its client. The machine never had the secret. The texts of failures are recorded ones of this version. Not tried at a real server that wants an application, Slack included, and not on the hosted installation.

### 2027-01-01 · Connectors that the harness connects to

Claude Code 2.1.358 with a stand-in model and a stand-in MCP server that rotates refresh tokens and ends a sign-in when an old one comes back. The sign-in ran on a pseudo-terminal in the image of the sign-in service, and was renewed there by the program itself. A turn got the access without the refresh token, asked before a tool ran, and went on with a new access after the server had refused the old one. Offline, with the scripted harness: three sessions whose access ended at the same moment led to one renewal.

### 2027-01-01 · MCP servers added on the machine

On the hosted installation, with a real model at Daytona (`machine-servers.live.ts`): the server of a repository was offered and not used, one that was added in a terminal was called in the next turn, and the one of the repository after it was enabled.


Claude Code 2.1.358 with a stand-in model, in a container (`machine-servers.live.test.ts`): a server added with `claude mcp add` was used in the next turn after the question, without the login of the harness in its environment. A sign-in with OAuth on a pseudo-terminal was used by the next turn, and removing the server took its tokens away. The server of a repository was not started until it was enabled, and was offered again after it changed. A connector with the same name won.

### 2027-01-02 · Chromium as the browser of a session

`e2e/desktop-browser.sh`, arm64, 1.9 GB of memory, in containers on a laptop, with the real installer, runtime, browser and CLI, and a small site on the machine. Chromium 156 on Debian 13 and Chrome 159 on Ubuntu 26.04, both with their sandbox:

- The agent began a sign-in with a state that counts once and typed half a form. A person took control, typed the rest in the same page over VNC and sent it. Nothing of the agent was attached after 6 ms at most. A link of a program opened as a tab meanwhile. After **Hand back** the waiting command went on within 0.3 s.
- `navigator.webdriver` was `false` for the agent, for the person, and without a port.
- After a crash two commands at once started one browser. After a stop of the runtime the cookies were there, also those that last until the browser is closed. With the setting off there was no port.
- Installation 62 to 75 s, of which the browser 32 to 44 s. 440 to 470 MB with five small tabs.

At the providers, before this was built, with the browser unpacked in the home of a session on amd64: the sandbox worked at Daytona (Debian 13) and Railway (Ubuntu 26.04). One tab took 448 and 460 MB, three real sites more 586 and 605 MB. At EC2 Chrome did not start that way, because Ubuntu's AppArmor lets only programs in known places use user namespaces. Installed as a package, as the product does it, it does start, see below.

At the providers, through a hosted installation, on new machines with Claude Code (steps `desktop-*` of `HOSTED_CHECK=experience`):

| | Daytona (Chromium) | Railway (Chrome) | EC2 `t3.small` (Chrome) |
| --- | --- | --- | --- |
| The browser has its sandbox | yes | yes | yes |
| First picture of the desktop, with the installation | 39 s | 50 s | 37 s |
| The browser after the first turns; at most with three real sites more | 522; 697 MB | 516; 524 MB | 486; 497 MB |
| Least memory available beside the harness at work | 1,991 MB | 1,428 MB | 1,027 MB |
| A person finishes the form that the agent began, in the same page | yes | yes | yes |
| Connections to the port of the browser: agent, person | 1, 0 | 1, 0 | 1, 0 |
| Cookies after a pause, also those until the browser is closed | kept | no pause | kept |

- After **Hand back** the agent went on with the page that followed the form. The sign-in page of a large site opened as usual for the person; nobody signed in, so **whether such a site accepts a sign-in is not verified**.
- Nothing ran out of memory. The cookies were 35 s old at the pause.
- Asked without naming `ask-person`, the small model that was used sometimes asked in the chat and ended its turn.
- Codex and Antigravity were not tried with this browser at a provider.

### 2027-01-02 · The way to machines, with terminals and desktops

`HOSTED_CHECK=latency`, one run, medians in ms, from a person about 45 ms from an installation in Asia:

| | You and the server | Server and machine | Echo of a key | Pointer | Picture |
| --- | --- | --- | --- | --- | --- |
| EC2, region of the installation | 42 | 1 | 43 | 38 | 43 |
| Railway, Singapore | 51 | 64 | 116 | 101 | 102 |
| Daytona, Frankfurt | 49 | 124 | 173 | 170 | 173 |

### 2027-01-01 · The shared browser at the three providers

With Firefox, which new machines had until 2027-01-02.

On new amd64 machines, by hand from a terminal. All of it worked at all three: a first `agent-browser open` that installs everything, `ask-person` with taking and handing back, `xdg-open`, `sensible-browser`, `$BROWSER` and `python3 -m webbrowser`, a login that waits for its callback on a port of the machine, and a second start of Firefox.

| | Daytona (3 GB) | Railway (2 CPUs, 2 GB limit, 256 MB swap) | EC2 `t3.small` (1.9 GB, no swap) |
| --- | --- | --- | --- |
| Machine ready after the message | 25 to 36 s | 40 to 88 s | 54 to 59 s |
| First page with the installation | 28 s | 70, 93, 130 and about 200 s | 51, 88, 93, 96 s; once not within 400 s |
| Firefox and its first page again | 0.8 to 1.3 s (empty page) | 11 to 20 s | 3.4 to 3.9 s |
| Firefox with three real sites | 768 MB | 756 MB | 706 MB |
| The three harnesses, started together but not signed in | 511 MB | 544 MB | 464 MB |
| Available memory with all of that | 1788 MB | 1190 MB, 79 MB swapped | 753 MB |

Then with real turns through the pages (**Open desktop**, **Take control**, **Hand back**, **Pause now**, **Terminal**, **Desktop**). Each harness used `agent-browser` and `ask-person` without being told how, and still knew the page after `/compact`. One harness at work, with Firefox and three real sites open:

| | Least available | Firefox | Harness | Terminal and Desktop after a pause |
| --- | --- | --- | --- | --- |
| Claude Code, Daytona | 1774 MB | 896 MB | 161 MB | 5 s, 12 s |
| Codex, Daytona | 1769 MB | 822 MB | 218 MB | 4 s, 10 s |
| Antigravity, Daytona | 1619 MB | 918 MB | 309 to 426 MB | 5 s, 11 s |
| Claude Code, Railway | 1151 MB | 827 MB | 165 MB | no pause is offered |
| Codex, Railway | 1227 MB | 786 MB | 200 MB | no pause is offered |
| Claude Code, EC2 | 717 MB | 826 MB | 158 MB | 19 s, 43 s |
| Antigravity, EC2 | 624 MB | 824 MB | 282 to 411 MB | 20 s, 44 s |

No process was killed for memory. **Not verified:** Codex at EC2, Antigravity at Railway, a build beside Firefox, why one installation at EC2 took over 400 s, and why one page at Railway never answered.

### 2027-01-01 · Background work with real models

Each of the three harnesses answered three messages in one to four seconds while a subagent and a command ran on, also across a reload. Bringing one into the conversation worked with all three. The runs found six faults, among them "Send now" that waited 50 seconds for a command of Claude Code, and a Stop that left a command of Codex running. All are fixed, with a test of the real CLI or the API for four of them and a recording for two.

### 2026-12-31 · The product on the hosted installation

At `fc462b4`, in parts again at `3d63b85`, in Chromium with real accounts of the three harnesses.

| What | Seen |
| --- | --- |
| Chat, model, limits | All three: a turn, one status everywhere, the model changed, a skill and a connector added to a running session |
| Repositories | All three: found in the dialog, cloned, the agent starts in it, `gh pr view` answers; two side by side; access for the chosen ones only. Only reading |
| Workspace | Files with all three; commits, changes and artifacts with Claude Code |
| Ports | Found and opened in 9.1 s the first time (the certificate), then 0.3 s; refused to others |
| SSH and editor | Shell, SFTP, a name and a key; cut 154 ms after the end of the access; VS Code 1.151.1 for Linux, in a container, opened a session after 15 s |
| Desktop | The first picture 40 and 49 s after it was opened for the first time, with the installation |
| Skills | All three: used without a question, a new version after a pause, gone from the next turn after switching off |
| Connectors | All three: a tool of a public server asks in Ask mode, works after Allow, and is gone after switching off |
| Plugins | All three: two public repositories, a start hook, a command, a skill, a bundled server that asks, all gone after switching off. A server with an address: Claude Code only |
| Provider profiles | Made, checked, turned on, deleted. **Always latest** installed Codex 0.180.0, and a turn worked |
| Secrets | None in events, messages, audit log, environment or the logs of 25 minutes |

### 2026-12-30 · Connections

With Claude Code at EC2: a value and a token of a Vault on the internet that trusts the identity of the installation, a revocation in Vault's log for every login, and a page behind a WireGuard server that answered only while the session had the network. Nothing secret was left in events, logs or on the machine. A connection with named policies failed there; that is corrected and was tried against a Vault in a container only. AWS ran against a stand-in for STS that checks the signature of the identity token.

### 2026-12-30 · What Antigravity can do

"CLI" is the real 1.6.6 without network and with a stand-in model, through the adapter. "Hosted" is the installation at `fa1fb4b`, or the commit that is named, with a real login of the free plan.

| Capability | Status | Evidence |
| --- | --- | --- |
| Images (PNG, GIF, WebP) | works | CLI: the same bytes reach the model. Hosted: the text, colour and shape of a drawn PNG |
| Approval of commands, files and connector calls | works | CLI: allowed and declined, also two at once. Hosted: a command, allowed and declined, and one of a subagent |
| Going on after a refusal | works, with a second prompt | CLI, hosted |
| Connector tools in every turn | works, after a correction | CLI, with a gateway that takes 0.3 s for each answer, in a new and in a resumed session. Hosted at `54b7cd1` |
| A connector call that waits for a person | works beyond the CLI's own 180 s | CLI: answered after 200 s. Hosted at `54b7cd1`: allowed after more than 200 s |
| Long results of a connector | shown | CLI. Hosted at `3f8d22c`: 23,000 characters |
| Questions about the CLI's own files | none | CLI. Hosted at `3f8d22c`: in Ask mode one question for one connector call |
| Plan mode | reads, also with commands; changes nothing | CLI, hosted |
| Model and effort, and what answered | works | CLI. Hosted: Hydrogen and Helium, no choice, and a model that the plan lacks with an effort |
| Limits of the plan after a turn | works | Hosted: the plan and its weekly window, the only one that a free plan has |
| Limits between turns | works (M9-12) | CLI with a stand-in for Google: an expired login is renewed. Hosted at `0591a97`: the vendor's numbers of now, after 7 s |
| Subagents: messages, calls, questions, tokens, result | works | CLI, hosted; every token has a model |
| Stopping one subagent | not possible | CLI: a cancel with its ID does nothing |
| Background commands: output, exit code, stop, a second answer | works | CLI. Hosted: listed, stopped alone, and no process left |
| Interrupt, and going on in the same conversation | works | CLI. Hosted: 1.7 s, no process left, and the conversation known after a reload |
| Errors of the model end the turn as failed | works | CLI, with an answer 403 |
| Messages that start with `/` | reach the model | CLI |
| Hooks of a repository | off, except in `auto` without exceptions | CLI |

Writing to a subagent and stopping everything came later (see background work above).

### 2026-12-30 · Images, effort and changes with real models

At `7c7b435`, two runs each with Claude Code (`haiku`) and Codex (`gpt-6-luna`). Both named the word, number, colour and shape of drawn pictures as PNG, JPEG, WebP and GIF. Too large and wrong files were refused with their reasons. A local commit of the agent was shown as "1 commit ahead, 1 not pushed". No CLI says which effort it used.

### 2026-12-30 · Terminal at a distance

With 174 to 182 ms to the machine, keys were drawn after 3 ms (median, 16 at most) and echoed after 179 (220 at most). Ctrl+C ended an endless `yes` in 0.9 and 1.9 s. After a broken connection the screen was complete 0.2 s after the network was back. Never measured with packet loss, or at EC2 and Railway.

### 2026-12-30 · Checks in GitHub Actions

The full set passed in every job in 16 minutes (run 52793239822). With three old bugs put back, the tests that the affected tier chose found each. The full set with plugins passed in run 52925431208. Two tests failed once each on a busy computer, without a known cause: `harness-accounts.integration.test.ts` "fail when the stored credential cannot be read", and the start of the server in `gateway.integration.test.ts`.

### 2026-12-29 · A private repository

With a real fine-grained token, reading only, a private repository was cloned at Daytona (1.9 s) and EC2 (2.8 s), fetched again after a pause at Daytona, and could not be fetched after the account was disconnected. No token was found on either machine or in the logs.

### 2026-12-29 · The first sessions at three providers

| | Daytona | EC2 | Railway |
| --- | --- | --- | --- |
| Claude Code: two turns with a file, streamed, approvals | passed twice | passed twice | passed twice |
| Codex, the same | passed once | not run | not run |
| Terminal; `script` and `stty` on the image | yes | yes | yes |
| Idle, then another message | paused and resumed | stopped, started, runtime started again | destroyed; a new machine with the conversation |
| Machine gone in the provider's own inventory | yes | yes, with its security group and volume | yes |
| A connector through the public gateway (M8-03) | yes | yes | not run |
| A page and 5 MB through a port (M7-04) | yes | yes | yes |
| An upgrade of the installation with an idle session | went on | not run | not run |

A browser opened the finished sessions at the public address. The logs and a dump of the database had none of the credentials used, and the disk of a Daytona machine no token of Claude Code. The live tests of the adapters passed too: EC2 9 of 9, Railway 10 of 10, with nothing left at either provider.
