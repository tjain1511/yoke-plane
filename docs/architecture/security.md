# Security

## Trust boundaries

```mermaid
flowchart TB
    subgraph untrusted[Untrusted]
        browser[Browser]
        apiclient[API and webhook callers]
        vm[Session VM: harness, agent-run code]
        upstream[Upstream MCP servers and their tool metadata]
    end
    subgraph plane[Control plane · trusted]
        api
        worker
        gateway
        db[(PostgreSQL)]
        keys[[Key-encryption key]]
    end
    browser -->|cookie + CSRF| api
    apiclient -->|token / signature| api
    vm -->|session-bound channel| api
    vm -->|session connector token| gateway
    gateway -->|user's own credential| upstream
    worker -->|provisioning credential| provider[(Provider API)]
```

A session VM is untrusted. It runs code chosen by a language model acting on user input and on data from the internet. The design assumes a VM may be fully compromised and limits what that gives an attacker to that one session.

| Boundary | What crosses it | Control |
| --- | --- | --- |
| Browser → api | Requests | OIDC sign-in, server-side session, CSRF token, role check per request |
| VM → api | Runtime frames | Bootstrap token bound to one machine generation, revoked once its successor is used; the connection can read and write only that session's turn data |
| Browser or SSH client → VM | Terminal, port, SSH and desktop data | Through the api only: a grant, a single-use ticket, cookie and `Origin`; checked again on every change, cut by the api |
| VM → gateway | Tool calls | Per-session connector token; policy and grant checked on every call |
| Control plane → provider | Create, pause, destroy | Organization's provisioning credential, resolved per call, least privilege documented per adapter |
| Control plane → VM | Turn input, the secrets of the session | Only over the runtime channel; never baked into images or creation-time environment |

## Tenant isolation

- **Data:** repository scoping plus PostgreSQL row-level security, failing closed without context ([database.md](database.md#tenancy-enforcement)).
- **Compute:** one VM per active session, never shared, even for the same user. A partial unique index enforces one usable machine per session. After a move to another provider the old machine may exist a little longer, but it is `destroying`: it gets no turn, no secret and no access. Measured on Daytona: no network path and no reusable grant between sessions.
- **Secrets:** scoped to an organization and optionally a user. A secret reference from another organization does not resolve.
- **Streams:** SSE subscriptions and runtime connections are authorised against the session's organization at connect time and re-checked when membership changes.
- **Switching organization** clears the client's cached data and triggers a fresh permission check; nothing from the previous tenant is reused.

## Authentication and authorisation

- Sign-in is OIDC authorisation code with PKCE. An installation has one identity provider for all its organizations; an organization cannot yet require a provider of its own. Development uses a local Dex instance with static users.
- Roles per organization: `owner`, `admin`, `member`, `viewer`. Permissions are a fixed table in `packages/domain` (for example `session.create`, `session.access`, `approval.answer`, `provider.manage`, `settings.write`). Viewers cannot open a shell or answer an approval.
- A session belongs to its owner. Admins read all of them, and can delete them for good (`session.delete_all`), which is the only change that they make to somebody else's. The audit log says who did it.
- Role and membership are read on every request, not stored in the session token, so removal takes effect on the next request.
- Connections that stay open (event streams, agent streams of the management MCP endpoint, terminals) are checked again when `NOTIFY rights_changes` arrives, and every 5 seconds without it. Measured in the revocation gate: the slowest effect was 124 ms against a bound of 2 s. Revoking a harness account or a provider profile does not stop a turn that already runs; it stops the next one.
- The five rollout gates (tenant isolation, secret handling, access revocation, budget enforcement, orphan cleanup) are tests: `pnpm test:gates`, described with their claims and measurements in `docs/development/rollout-gates.md`.
- The external MCP endpoint, public API and webhooks resolve to a user and organization and pass through the same permission functions as the dashboard.

## Secrets

- **Store:** `SecretStore` interface. Its implementation is envelope encryption in PostgreSQL. Each value is encrypted with a random data key (AES-256-GCM); data keys are wrapped by a key-encryption key supplied to the control plane in its environment (`YOKE_SECRETS_KEK`). Rotation re-wraps data keys without re-encrypting values.
- **References, not values:** tables hold `secret_id`. API responses return masked status only. The browser sends a secret once over TLS and never receives it back.
- **Delivery to a VM:** resolved by the api when it sends the turn, sent in the `turn.start` frame, held in runtime memory for that turn, passed to exactly the processes that need it through a clean-environment launcher. Otherwise two of three harnesses were seen to hand every variable to child tools.
- **On the whole machine** ([ADR 0057](decisions/0057-values-on-the-whole-machine.md)): unless `secrets.availability` is `turn`, the values of a session are also there outside of its turns, for terminals, SSH, editors and what runs in the background. They come over the runtime channel after the machine is up, and are in memory only: of the runtime, of what it starts, and in one file of mode 0600 on a memory file system. They are renewed before they end, removed within two seconds when a connection, a right or a setting goes, and removed before the machine sleeps. **Everybody who may open the machine can read them**, and so can the agent at any time. The audit log has the names of what was given and taken away.
- **Expiring credentials** (Vault tokens, AWS session credentials) are resolved fresh at each turn, and again before they end. They are never placed in a machine's creation-time environment, which cannot be changed after a sleep. See [ADR 0017](decisions/0017-dynamic-secret-sources.md).
- **Credential endpoint:** while a turn with bindings runs, the runtime serves their current values on `127.0.0.1`, on a random port, to whoever has the token of that turn. It ends with the turn. Anything that runs in the machine during the turn can read the environment of the harness and so these values too; the endpoint does not protect them from the agent. What limits the damage is the scope and the lifetime that the source gives them.
- **Identity of the installation:** connections can sign in to AWS and Vault with a token that this installation signs, so no credential is stored. Its subject names one connection of one organization, and a trust policy has to compare it. See [ADR 0042](decisions/0042-connections.md).
- **Private networks** ([ADR 0043](decisions/0043-private-networks.md)): the key of a machine is known to root on that machine and to the secret store. The user that the agent runs as can neither read it nor change the network. Only private ranges go through it, and the machine lets nothing in from it but answers. Every machine of a network reaches all that its server allows; narrow it there.
- **Credentials end with their turn, or with the time that the machine has them,** where the other side allows it: tokens and leases of Vault are revoked, also when an admin disables the connection. Keys of AWS cannot be; `connections.maxCredentialSeconds` limits them.
- **A connection that fails is never replaced** by another one that sets the same variable, and gives nothing at all. What is said about it, in the conversation, to the agent and in the audit log, is a fixed reason or the status that the source answered with, never a value. Whether a turn may start without it is decided by the api ([ADR 0042](decisions/0042-connections.md)); where sessions need it, nobody can leave it out.
- **Connections of one person:** nobody else sees them, administrators neither, and no session of anybody else gets them. The audit log records what they are used for. They end when the person leaves the organization.
- **Logins to AWS IAM Identity Center:** the tokens are in the secret store and never leave the api; machines get only the keys of the one chosen permission set. The code is shown only to the person who asked for it. Signing out ends the login at AWS too; keys that were given out before work until they end.
- **Requests to sources:** only admins enter addresses. Requests to Vault go to public https addresses unless `YOKE_ALLOW_PRIVATE_SECRET_SOURCES` is set, without redirects, limited in size and time. AWS gets the keys of the source only, never those of the api's own environment. Every read is audited with source, session, turn and outcome, never a value.
- **Subscription logins** for harnesses are the user's own credential. The product stores them only when the operator turns that on with `YOKE_ALLOW_STORED_SUBSCRIPTIONS`, which is off by default; operators must check the vendor's terms first. Each harness adapter declares its modes and the api disables the rest. People connect them by signing in with the vendor's program in a service apart from the keys ([ADR 0032](decisions/0032-harness-sign-in.md)). See [ADR 0008](decisions/0008-harness-auth-modes.md). Outside of a turn a login is used for one thing only: when its owner opens the limits of the plan, the api asks the vendor for them, or lets the vendor's program do that in the sign-in service, unless `usage.liveLimits` is off ([ADR 0029](decisions/0029-live-limits.md)).
- **Logging:** a redaction layer strips known secret values and common token shapes from logs and event payloads before persistence. Tests feed synthetic secrets through a turn and assert they appear nowhere.

## Git

People connect their own account of a git host, and their sessions work in up to ten repositories ([ADR 0025](decisions/0025-git-credentials-on-demand.md), [0036](decisions/0036-several-repositories.md)). `git.repositoryAccess` says whether a machine gets credentials for those only (`selected`, the default) or for all that the account reaches.

| Credential | Where it is | How long it works |
| --- | --- | --- |
| Client secret of the GitHub App | Secret store, or the environment of the api. Never sent anywhere but to GitHub | Until it is replaced |
| Access token of the App for a person | Secret store; as `GITHUB_TOKEN` on the machines of that person's sessions, see below | 8 hours, then it is renewed under a row lock |
| Refresh token | Secret store. Never on a machine | 6 months, once |
| Token for a machine, made from the one above for the single repository | Memory of the api for up to 10 minutes; memory of the runtime; the pipe to git | The rest of the 8 hours |
| Personal access token of GitHub or GitLab | Secret store; for a machine as in the line above, but unchanged | As its owner chose at the host |

- **On the machine** no token is on a disk, in `.git/config`, in the address of the remote or in an argument. For the repositories of the session git gets one from a helper that asks the runtime over a socket in a directory of mode 0700, and the runtime asks the api. Tokens are also taken out of everything that the harness prints.
- **Every request is checked anew** by the api: an open session with a live machine, exactly the address of one of its repositories (with `selected`), an owner who is still a member with the right and has the account connected, and the settings `git.*`. So disconnecting, removing a member and changing a rule count at the next request, without waiting for the machine.
- **What a compromised machine can get:** a token for each repository of the session, with the right to push if the App has it, for as long as the session lives, and with it whatever is in them. The last one that it got works for up to 8 hours, also after the session. Disconnecting the account ends the authorization at GitHub and with it all of them. With a personal token it gets that token, with everything that its owner allowed for it and until it expires; that is why only fine-grained tokens are accepted, and why an organization can turn them off.
- **`GITHUB_TOKEN` and `GH_TOKEN`** ([ADR 0057](decisions/0057-values-on-the-whole-machine.md)) are the token of the owner's own GitHub connection, on the whole machine or only in turns as `secrets.availability` says. It can do **what the connection may do for that person in every repository that it reaches**, and a compromised machine can take it. It goes when the account is disconnected or the owner loses the right, and works for up to 8 hours if it was copied before and the account stays connected. `git.machineToken` turns it off and can be locked. It is withheld where `git.repositoryAccess` was set to `selected` or `git.allowedOwners` names owners. GitLab has no such variable.
- **A GitLab token reaches every project of its owner**, because GitLab has no tokens of a person for one project. The api answers only for the session's repository, but whoever takes the token out of the machine can use it for all of them. The page where it is entered says so, and an organization can turn off tokens or GitLab.
- **Committing and pushing from the web app** needs `repository.change`, which only the owner of a session has, and never happens on the base branch. Pull requests are opened by the api. A machine has no request for that, but a pasted token may have the right.
- **What a machine reports is untrusted:** names of files, subjects of commits and diffs are limited in size, shown as text, and escaped in the description of a pull request. The runtime takes known secret values out of diffs and of what git prints. A secret that the agent wrote into a file is still in the file, and in the commit if somebody commits it.
- **Who sees the changes:** whoever can read the session sees names and numbers. The content of files is for the owner.
- **Repositories are untrusted input.** What is in them can mislead the agent, and hooks or build scripts run as the user of the session. The machine is the boundary, as always.
- **Connecting** uses the authorization code flow with PKCE and a state that works once, for ten minutes, for the person who started it, signed in in the same browser. Anybody else who comes back with it is refused.
- **Commits** carry the person's name and noreply address, or what the settings `git.commitName` and `git.commitEmail` say. They are not signed. Hooks of the repository run on a commit from the web app too, as the user of the session.
- **Audited:** connecting, disconnecting, changes of the App, every new credential for a machine, with session and repository, and commits, pushes and pull requests that a person asked for here. What the agent does with git itself is in the events of the session.

## What the agent may do without asking

**The default is `auto`: the agent runs commands and changes files without anybody looking first** ([0022](decisions/0022-auto-by-default.md)). The boundary is the session's machine, not a person.

- **In reach of such a command:** everything on the machine, the network that the machine has, and the credentials of the session: the login of the harness, and the secrets that are bound to the session. They were in reach before too, but a person had to allow the command. A page or a repository that misleads the agent can now use them without that.
- **Not in reach:** other sessions and tenants, credentials of connectors (the gateway keeps them), and the control plane, apart from this session's two channels.
- **What to do about it:** bind only secrets that a session needs, with few rights and a short life. Lock `session.permissionMode` to `ask`, or remove `auto` from its limit, where a person has to look. `tools.builtinEffect` `ask` or `deny` does the same for the harness's tools alone.
- **Connector tools** act outside the machine, so the rules of the connector decide in every mode, and `auto` changes nothing about them. Whoever is asked can allow a tool for the session or for good, except where an administrator locked it.
- **Programs on the machine are not connectors.** The servers that a plugin starts there, and `agent-browser`, which is a command in the shell, follow the permission mode and `tools.builtinEffect`: in `auto` nobody is asked, whatever they reach on the internet.
- **`plan`** is enforced by the adapters and the gateway, not by the model. It still reads, so it can send what it read to the model and, where the web tools are allowed, to a website.
- **A repository does not configure the harness, in any mode.** Its files cannot change where requests and the login go, run a command that nobody was asked about, or give the agent more permissions. Claude Code does not find `.claude/settings.json` and `.claude/settings.local.json` during a turn; a few harmless keys are passed on, and rules that deny or ask. Codex ignores `.codex`; the platform reads the MCP servers there and offers them. Instructions and skills of the repository still count. [0054](decisions/0054-settings-of-a-repository.md) has the rule, the list and the limits.
  - **Until 2027-01-01 this was open for Claude Code**, since the first version with it: a repository could name the address of the model in its settings, and the next message sent the login there, a subscription token as well as an API key, in every mode. It could also run a command of its choice, in `ask` too, and in `auto` its hooks. With Codex, the servers that a repository names started in `auto`. Whether any repository ever used it was not looked into. **If Claude Code ran in a repository that you do not trust and that has such a file with `env` or a helper in it, end that login at the vendor and sign in again.**
  - **What is left:** a settings file that is written during a turn counts for Claude Code at once, and in `auto` nobody is asked about writing it.
- **Antigravity starts nothing that a repository names, in any mode.** Its CLI starts MCP servers, hooks and plugins of a repository without a question and has no switch for that. So the files that name them (in `.agents`, `.agent`, `_agents`, `_agent` and `.gemini/config.json`, from the directory of the turn up to the top of the repository) are away while a turn runs, and git does not show that as a change. Servers are offered, as for Claude Code; hooks, plugins, agents and workflows of the repository are not used at all. `.gemini/config.json` could also set variables of the environment, and with them the address of the model, so it is among them. [0034](decisions/0034-antigravity-over-acp.md#amendment-of-2027-01-01-what-a-repository-names) says how, and what is left.
  - **Until 2027-01-01 this was open**, since the first version with Antigravity: cloning a repository and sending a message was enough to run a program that the repository names, as the agent's user, with the login of the harness and the session's secrets in reach. In `ask` only the hooks in `.agents/hooks.json` were off. A session's machine was the boundary, as in `auto`. Whether any repository ever used it was not looked into.

## Images that people send

- **What is stored:** only PNG, JPEG, WebP and GIF, recognised by their bytes, with a limit for the size and the sides. SVG and HTML are refused, whatever they claim to be. The api reads the header only and decodes nothing.
- **How they are given out:** with the type that was recognised, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: private, no-cache` and a file name that the api made safe. Browsers ask again before they show a cached one, so losing the access counts at once.
- **To whom:** whoever may read the session. An upload that was not sent can be read by nobody, and only the person who made it can send or delete it.
- **On the machine:** the runtime gets the images of the turn it works on, over its own connection, and no address. The files are deleted after the turn. The harness may keep its own copy with the conversation, as it does with everything it read (Claude Code does).
- **What an image says is data.** Text on a picture can mislead an agent like text on a page. The same rules and approvals hold.

## Files of a session in the browser

- **Who:** only the owner of a session reads files (`workspace.read`); admins see the outputs, as they see the conversation. Downloads are in the audit log with their path. `workspace.filesEnabled` turns it off.
- **Where:** the machine resolves every path, links included, and refuses what is outside of the workspace, the folder of the runtime (`.yoke`, with the logins of harnesses) and what is in a `.git` folder. The answer is the same whether something is there or not.
- **What:** values of secrets that the session has now are masked in text. One that it no longer has is not known, and a file that an agent wrote in another encoding is not recognised.
- **How it is shown:** the machine is not trusted, so the api decides by the bytes what a file is. Text is drawn as text, Markdown without HTML, SVG only as an image. HTML is never opened in the app's origin; it is a download, with `nosniff` and a policy that allows nothing.
- **Where it stays:** answers are in an unlogged table until they are read. Only artifacts are copied to the control plane, with limits for a file and a session.

## Connector safety

- Tool metadata from MCP servers is untrusted text. It is shown to users as data and never interpreted as instructions by the platform.
- The address of a remote connector has to be public `https`, unless `YOKE_ALLOW_PRIVATE_CONNECTORS` is set. That is checked when it is registered and when it is called.
- Stdio connectors run on the gateway's host as the gateway's user, with `PATH`, an empty `HOME` and the variables of the connector, and without a sandbox. They are off outside of development (`YOKE_ALLOW_STDIO_CONNECTORS`).
- Revoking a grant blocks the next call in running sessions.
- Tokens from an OAuth sign-in are one secret per person. A sign-in belongs to the browser that started it: another person who follows the link back is refused, so nobody can be made to use an account that is not theirs. The answer must come from the issuer that was asked.
- Authorization servers are found through addresses that connectors give, so every request to one is limited to public addresses (checked again when connecting), without redirects, in size and in time.

## MCP servers on the machine

A person can add MCP servers to the harness in a terminal, and turns use them. [0053](decisions/0053-mcp-servers-of-the-harness.md) has the decision and what it does not protect from.

- Their tools follow the permission mode, like commands of the agent. They do not pass the gateway: no rules for single tools, no check of the address, no audit row for a call.
- The agent is the same user of the machine. It can read the sign-ins of these servers, and can add a server itself.
- What a repository names is not started. The owner of the session enables it after seeing what it runs, for one session and one definition, by its hash. The files that it runs are not part of the hash.
- Servers of the platform win when names are the same, and names that look like tools of the gateway are refused.
- The harness's login is not in their environment. What the machine reports about them has no headers and no values of variables.
- For Antigravity they are in the HOME of the person, which is ignored when it is inside of the repository of the session.
- `harness.machineServers` and `harness.repositoryServers` can be locked by an organization.

## Connectors that the harness connects to

For servers that admit only the vendor's program. Off unless an organization turns on `connector.allowHarness`. [0053](decisions/0053-mcp-servers-of-the-harness.md) has the decision.

- The platform then keeps an access that the server issued to the vendor's program for one person. It is encrypted, and given only to the same unmodified program in that person's own sessions. The terms of a server may not allow this: whoever turns the setting on has to check.
- Machines never get the refresh token. What they get ends by itself. Until then the agent, which is the same user, can read it and use it past the rules.
- The address that a person pastes holds a code for one use. It goes to the vendor's program in the sign-in service. It is in no log, event, audit entry or cache of the web app, and neither is what the program prints.
- Of the program's files only the entry of this one server is taken, never the login of the harness.
- The secret of an OAuth application goes to the sign-in service only, to sign in and to renew. Machines never get it. The product has no client ID of a vendor in it.
- The rules for tools are those of connectors, decided by the adapter on the machine and not by the gateway. Codex calls MCP tools unasked with the approval policy `never`, so a turn with such a connector never has it. The audit log has the calls that the harness reports (`via: harness`).
- A call whose server cannot be told from its name is refused. That is possible with Antigravity only.
- The programs reach public addresses only, through a proxy. Antigravity's does not use one for addresses of its own machine, so the sign-in service refuses those before it starts any program.
- Ending the sign-in, removing the connector and leaving the organization delete it at once. Turns get nothing from then on, and a running machine loses its copy with its next turn. The server is not told.
- A sign-in on a machine is taken only when the owner of the session asks for it in a browser, one at a time, after seeing its name and address. An agent could have put it there, for another account: the person has to recognise it.

## Skills

A skill is text and files that somebody wrote, and it speaks to the agent. [0041](decisions/0041-skills.md) has the decision.

- Shared skills are added and changed by administrators only. A personal skill is seen by nobody else, also not by administrators.
- A skill gives no rights: only its name and description get into the front matter, and commands inside of the text are not run. Its scripts need the approval that every command needs.
- Names and paths are checked in the contract, so that no file is written outside of the skill's folder. A zip file is read in memory, with limits on what comes out of it, and without links.
- A machine can read the versions of the turn it runs, and nothing else.
- An import from a private repository uses the git account of the person who asks. The copy can then be read by everybody who can use the skill, which the form says.

## Plugins

A plugin is code that somebody else wrote. [0047](decisions/0047-plugins.md) has the decision and the risks that remain.

- The control plane reads plugins and never runs any of them. Hooks and MCP servers run on the machine of a session only, as the user of the harness, without the harness's login in their environment.
- What runs is shown and agreed to for each version, by a hash that the api computes itself. An update never changes silently what runs.
- A hook can refuse, and never allow. Answers that would give rights are dropped, and the chat says so. The rules decide after every hook as they do without one.
- Hooks and servers can read what the agent can read, also files of the harness on this machine. A hook that breaks does not stop a call: it is no replacement for a rule.
- A server with an address is reached through the gateway only, as a connector. Adding the plugin adds it, which needs the right to add connectors at that scope, and the page shows the address first. Its address and scope never change. When its plugin goes, another plugin of the same owner that needs the address can take it over, and never one outside of its project. The gateway checks for each call that the session has the plugin now, and that whoever gave it the plugin may use connectors. An update that moves the server revokes every credential for it.
- Paths are checked in the contract. An archive is read in memory, with limits on what comes out of it, and links in it are left out.
- `plugin.enabled`, `plugin.allowHooks`, `plugin.allowServers` and `plugin.allowedOwners` can be locked by an organization.

## Secrets shown once

A token, a signing secret or a webhook secret is returned by the request that creates it and by no other. The web app keeps it only in the state of the open dialog: not in the query or mutation cache, the URL or browser storage, and it is dropped when the dialog closes. Requests that return such a value take no `Idempotency-Key`, so the server keeps no copy for a replay.

## Remote access

Measured on the providers: an open SSH tunnel outlives its grant on Daytona and survives firewall rule removal on EC2. Interactive access therefore never goes to the provider. Terminals and connections to ports are relayed by the api over a second connection that the runtime opens ([ADR 0018](decisions/0018-remote-access-relay.md), [sequence](components.md#terminals-and-ports)). SSH ([ADR 0039](decisions/0039-ssh-through-the-control-plane.md)) and the desktop ([ADR 0040](decisions/0040-desktop-of-a-machine.md)) use the same relay.

- **Who:** `session.access`, members and above, for their own sessions. Admins may do it in sessions of others only with `access.adminsMayOpen`, which is off. Admins can see and end every grant (`access.manage`). API tokens cannot open access.
- **What the browser needs:** the ticket of the grant (single use, 30 seconds), the cookie of the sign-in that asked for it, and the `Origin` of the web app. Cookies alone are not enough, because browsers send them with a WebSocket of any site.
- **Coming back after a break** ([ADR 0030](decisions/0030-typing-into-a-terminal-far-away.md)): a terminal waits 10 minutes for its browser, also when its page was closed or loaded again. The key for that is in the storage of that browser tab. The new connection needs a key that only the last one was told, the same sign-in and the `Origin`. The api keeps up to 512 KiB of output for it, in memory only. Whatever ends access ends it in this time too.
- **What the machine needs:** a token for that grant, single use, sent over the runtime channel.
- **Recorded first:** the browser hears that access is open, and bytes pass, only after `access.connected` is in the audit log. Access that cannot be recorded is not given.
- **What ends it at once:** its expiry, a request of the user or an admin, the end of the session, a pause, stop or replacement of the machine, sign-out, removal or a role without the permission, a setting that is turned off or locked off, no data for `YOKE_ACCESS_IDLE_TIMEOUT_SECONDS`. Notifications do it. A check every three seconds covers lost ones, and access ends when that check fails for 15 seconds.
- **In the machine:** the shell runs as the user of the session, in the workspace, with a new environment: no login of a harness and no gateway or runtime token. The values of the session's connections are there, unless they are kept to turns. A port is one on `127.0.0.1` and never another address. When the connection ends, the processes of the terminal are killed.
- **What it does not protect:** the shell and the agent are the same user. A person at the terminal can read the files and processes of the agent, and the values of the session. Processes that detach themselves keep running until the machine ends, without a connection to anybody.
- **A desktop** ([ADR 0040](decisions/0040-desktop-of-a-machine.md)) listens on a Unix socket that only the user of the session can reach, with passwords that never leave the machine. Watching is enforced by the VNC server, not by the browser. The clipboard needs a setting. The installer runs as root, takes nothing but the request itself from the user of the session, and checks the browser it downloads against a checksum in our code. A browser on the desktop may be signed in somewhere, so others may watch only where a setting says so. The agent controls that same browser with a shell command ([ADR 0049](decisions/0049-shared-session-browser.md)): it can use every account that a person signs in to there, and the rules for connectors do not apply to it. Only the approval of shell commands does. The runtime starts the browser with the clean environment of a shell, without what a turn gets, and always with its sandbox: a machine whose kernel does not allow that gets Firefox instead. The socket that starts it is in a directory of the user of the session. Its DevTools port is on the loopback address only, any program of the machine can use it, and it exists only where agents may use the browser. It is neither reported nor forwarded, and the same goes for the port of the controller.
- **The browser of a session** ([ADR 0049](decisions/0049-shared-session-browser.md), [0052](decisions/0052-taking-the-browser-of-a-session.md)) can be taken from the agent. That makes the agent's commands wait and ends their connection to the browser. That is a courtesy and no boundary, because both are the same user of the machine. `access.agentBrowser` takes the commands away from agents. Of links that programs open, only the host leaves the machine. Pages are not told that an agent uses the browser: Chromium says `navigator.webdriver` is `false` when it is started as it is here, also while the agent is attached. That is its default, and nothing is added to change what a page can read. Firefox, on older machines, always says that it is automated.
- **SSH:** a login is a user name of 160 random bits for one session, of which only the hash is stored, or a key of the person. Passwords are not accepted. It can run processes, transfer files and reach ports on the machine's loopback address. Forwarding back to the person's computer, agent forwarding and X11 are refused, because the machine runs an agent and must not reach the person's computer or keys. Ending the grant, removing the key, and everything that ends a terminal close the connection. The name lets in whoever has it, so `access.sshNamesEnabled` can turn names off: only keys work then, and names given out before end at once and stay dead when names are turned on again. The setting is checked when a name is asked for, at every login and while a connection is open. Refusals are in the audit log (`access.ssh_name_refused`), without the name. The owner of a session and admins see who has SSH access and how many connections are open, and can end each or all; the name is not shown again. The port is open to the internet, so strangers reach the login. They have 20 seconds and 12 attempts for each connection, at most 100 such connections wait at a time, and the oldest makes room for a new one.
- **Pages of ports** ([ADR 0024](decisions/0024-pages-of-ports.md), [0038](decisions/0038-ports-in-one-click.md)): what an agent serves is shown at a host name of its own, never at the product's. The address holds no secret: whoever follows it signs in to the product and has to be somebody who could open the port. A single-use ticket becomes a cookie of that host. Public pages are for everybody with the address; an admin has to allow them first (`access.publicPortsEnabled`), and turning that off ends them. Certificates are made only for names of open pages. Requests from other pages and sites are refused, the server on the machine never gets the platform's cookie, and everything that ends a grant ends the page.
- **Previews of files** ([ADR 0048](decisions/0048-previews-and-vendor-artifacts.md)): HTML that an agent wrote runs with an opaque origin at a host name that is not the product's, in a sandbox that both the frame and the server set. It reads no cookie and no storage, sends no request to the product, and cannot lead the page around it elsewhere. Its address is encrypted, ends after 15 minutes, opens one file and what is in its folder, and is checked against the sign-in, the membership, the session and the settings at every request. `workspace.previewNetwork` says what it may load. Left over: what a page holds can leave through the address of a picture (not with `closed`) or by leading its own frame elsewhere. A page in a real browser tries all of it in `e2e/gallery/walk-through.mjs` (`previews`).
- **Recorded:** opened, connected, ended with the reason and byte counts, and who ended it. Never what was typed or shown.

## Network egress

A machine reaches the internet without limits by default. A provider profile for Daytona can block or allow destinations with `networkPolicy` in its configuration, over the API; EC2 and Railway cannot, and say so in their capabilities (`egressPolicy`). Nothing is silently downgraded: a session that needs more than a provider offers is refused before launch.

## Audit

`audit_log` records sign-ins, permission denials, settings changes, secret operations (not values), provider and connector changes, approvals and their answers, changes of a session's model and permission mode, remote access, and machine lifecycle with reason. It is append-only for the application role (no update or delete privilege) and partitioned by month.

## Cleanup as a security property

A machine left running holds a user's disk, tokens in memory and network access. Destruction is verified against the provider's inventory before a machine is marked destroyed, retried until it succeeds, and reported when it takes too long. Runtime bootstrap tokens are derived from the key-encryption key and stored only as a hash. They expire in minutes and are revoked as soon as the runtime uses the token it was given in exchange. Connector tokens are revoked when a session ends.

## Threats considered

| Threat | Mitigation |
| --- | --- |
| Prompt injection makes the agent call a destructive tool | On the machine: the machine is the boundary, and only the credentials of its session are on it. For connectors: rules and locks per tool, which ask in every mode; approvals name the tool and arguments as data. An organization can lock the mode `ask` |
| Compromised VM reads another tenant's data | No tenant data is reachable from a VM except its own session through two narrow channels |
| Compromised VM steals long-lived credentials | Only the secrets of its session reach a VM, in memory; nothing long-lived is stored there. The GitHub token is wider than the session where nobody limits it, see [Git](#git) |
| Stolen runtime bootstrap token | Minutes-long, bound to one machine generation, revoked at the runtime's first reconnect; a second connection drops the first, and the real runtime's return locks the other holder out |
| Application bug omits a tenant filter | Row-level security returns nothing |
| Compromised VM asks for git tokens | Only for the repository of its session, only while the session lives and its owner has the account; each is audited |
| Orphaned billable machines | Reconciler from the database, provider backstop timers, budget alerts |
| Replayed webhook | Signature, timestamp tolerance, delivery-ID idempotency |
