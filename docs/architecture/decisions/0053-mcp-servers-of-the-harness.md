# 0053 · MCP servers of the harness itself

**Status** Accepted, 2027-01-01, with Claude Code, and [Codex](#codex) on the same day. [Amended](#amendment-of-2027-01-01-antigravity) then with Antigravity. Extends [0015](0015-gateway-token-and-stdio-placement.md), [0016](0016-oauth-for-connectors.md), [0022](0022-auto-by-default.md), [0032](0032-harness-sign-in.md) and [0047](0047-plugins.md).

Until now a chat turn knew the MCP servers of the platform only: connectors through the gateway, and those of plugins. What a person added to the harness in a terminal of the same machine was never used, for two reasons: the adapter gives Claude Code a file of its own with `--strict-mcp-config`, and a terminal had another home than a turn, so a sign-in there went to files that no turn reads.

## Servers that somebody added on the machine

1. **One configuration.** Terminals, SSH and editors get the documented variable of the harness for its folder (`CLAUDE_CONFIG_DIR` for Claude Code), set to the one that turns use. So `claude mcp add` and `claude mcp login`, typed in a terminal, are what the next turn sees. `HOME` of the person stays as it is, and so does the place of the harness's login. The variable applies to shells that start after the machine has the new runtime.
2. **The adapter reads them and stays strict.** Before each turn it reads the servers of the user and the local scope and writes them into its own file beside those of the platform. The strict flag stays: what runs is what the adapter wrote, and nothing that it did not look at.
3. **The platform's win.** A server with the name of a connector or of a plugin's server is not used, and the person is told which. So are names that could be taken for a tool of the gateway (`yoke`, `__`). Between two of the person's, the local one wins, as in the CLI.
4. **Their tools follow the permission mode**, like a command of the agent: in Ask each call is a question, in Auto nobody is asked. They are the person's additions to their own machine. Rules for single tools exist for connectors only.
5. **A repository's are offered.** `.mcp.json` of a cloned repository can name a program to start. Such a server is listed with everything that it would run, and used only after the owner of the session enabled it for this session. What is agreed to is the hash of its whole definition, so a changed one is asked about again. For Antigravity these are the servers in the `mcp_config.json` of its folders and of the plugins there; [0034](0034-antigravity-over-acp.md#amendment-of-2027-01-01-what-a-repository-names) says why it needs more than that. Servers with a directory of their own (`cwd`), or with the login of the harness in their address or headers, cannot be used there.
6. **They live and end with the machine.** The panel says so, and points to connectors for what should follow a person.
7. **Two settings**, both lockable: `harness.machineServers` (on) switches all of this off; `harness.repositoryServers` is `ignore`, `offer` (default) or `use`.

The adapter reports the servers with their state as the CLI sees it (`mcp_status`), only when something changed. The api keeps the last report, so the panel has a list while the machine sleeps. While it runs, the machine is asked. Removing one runs the CLI's own `mcp logout` and `mcp remove`.

## What this does not protect from

- The agent runs as the same user as the person's shell. It can read what these servers need, and it can add one itself, which then counts as the person's. The permission mode decides about the command that does so.
- Enabling covers the definition, not the files that it runs. A repository can change its `server.js` without a new question, as it can change its tests.
- Their calls do not pass the gateway: no rules for single tools, no check of the address, no audit row for a call. The conversation has the call and its result.
- The settings of the CLI that somebody makes in a terminal now count for turns too. The rules of the platform are given as flags and win.
- A server that does not answer can delay the start of a turn, by up to 30 seconds.
- The login of the harness is not given to these servers, and references to its variables in their address and headers are emptied.

## Not chosen

- Dropping the strict flag. The CLI would also start what a repository brings, and a name clash would be decided by the CLI.
- Moving the person's `HOME` into the harness's folder. Every other program would put its files there.
- Hiding these tools behind rules like those of connectors. Nobody else can see or use them, and there is no list of tools before the first use.

## Connectors that the harness connects to

Some MCP servers admit only the programs that their operator knows. The gateway is none of them, and it must not say that it is. The vendor's own program in a session is one. Signing in with it in every session is work that nobody will do. So a person signs in once, and all their sessions with that harness use it.

1. **A connector says who connects.** `harnesses` of a connector is null (the gateway, as before) or a list of harnesses. Then the address, the sessions, the rules for its tools and the list of its tools are as for every connector, but the gateway does not know it. Each person has a sign-in of their own. There is none for the organization, and none with a pasted token.
2. **The vendor's program signs in**, unmodified, in the sign-in service ([0032](0032-harness-sign-in.md)): `claude mcp login` on a pseudo-terminal, with a home that has this server and nothing else. The person opens the address in their own browser and pastes the one where it ends, which holds a code for one use. It goes to the program and nowhere else. What the program prints is never logged, because a terminal repeats what is typed. Of its files only the entry of this server is taken; then the home is deleted.
3. **The refresh token never gets to a machine.** A turn gets the entry without it, so a machine holds an access that ends by itself, often within an hour. This is the answer to two sessions that renew at the same time: they cannot. When the access ends soon, or the server refuses it, the runtime asks the api for another one.
4. **One renewal at a time.** The api takes a lease on the sign-in, the unmodified program renews it in the sign-in service, and the result is stored if the version is still the one that was read. Everybody else waits for it and gets the same. If the server says no, the sign-in has ended: the session says so, and the person signs in again in the one place.
5. **The approval path is that of connectors.** The rules (allow, ask, deny, default Ask) are decided by the adapter when Claude Code asks for permission, also in Auto, and in Plan only reading tools run. An adapter that cannot ask does not offer this.
6. **Off by default.** `connector.allowHarness` is turned on by an organization, and can be locked by the platform. Its text says what is kept, and that the terms of a server may not allow it.
7. **The address is looked at, and nothing is registered.** The form says whether a server is open, wants a sign-in, or wants an application of one's own. That a server admits listed programs only is not in its metadata. It shows at the first sign-in, so the form and the failure name this way out.

### A server that registers nobody

Some servers let no program register itself, and take no document that describes one. Slack is an example: its MCP server admits applications of its marketplace, and internal ones that an organization made for itself. Then somebody has to make an application at the provider.

1. **Its client belongs to the connector**, as for the gateway ([0016](0016-oauth-for-connectors.md)): an ID, a secret as a secret reference, and scopes. A harness needs a port too, because the program is registered with the redirect address `http://localhost:<port>/callback`. The form proposes a random port and shows the address. Nothing opens there, since the person copies it.
2. **It is given to the program as its vendor documents it**: `oauth.clientId`, `oauth.callbackPort` and `oauth.scopes` of the server, and the secret in the program's own credential file. It is needed to sign in and to renew, so only the sign-in service gets it. Turns do not: a machine never sees the secret. None of it is part of the name under which the program keeps a sign-in, which covers type, address and headers.
3. **Another client ends the sign-ins** made with the one before.
4. **Nobody is offered a sign-in that cannot work.** The page asks the address first, and asks for the client in place of **Sign in** where the server registers nobody.
5. **The program really waits at the port** while somebody signs in, for up to some minutes. Two people cannot sign in with the same port at the same moment; the second is told so. Random ports keep connectors apart.
6. **A sign-in from a machine brings its client**, or is refused before anything is created. Without the client it would end at its first renewal. In a connector of the person the client is stored as if they had entered it. In one of the organization it stays inside of this person's sign-in, and nobody else's uses it.
7. **The product ships no client ID of any vendor**, and copies none from a plugin or another program. What a person used on their own machine is their configuration, like the token beside it, and is kept as part of their sign-in only.
8. **A failure says what happened**: the server registers nobody, it refused to, this installation does not allow the address, the port is taken, or the server cannot be reached. The words are ours, chosen by what the program printed. Each run has an outbound proxy of its own, which knows whether it refused something: to the program that looks like a refusal of the server.

### Keeping a sign-in that was made on a machine

Whoever signed in to a server by hand in a terminal can press **Use a sign-in in all my sessions**. The api then runs one command on the machine, through an access grant of the kind `terminal` whose ticket nobody gets, and reads names and addresses of the sign-ins there. For the one that the person chooses it reads that entry, and stores it as if it came from the sign-in service, in a connector with this address. An older runtime can do it too, because it is a command.

[0032](0032-harness-sign-in.md) says that nothing is taken back from a machine, because the agent there could have changed it. This is the one exception, and a person decides it each time: only the owner of the session, in a browser, after seeing the name and the address. An agent could have written an entry of another account there. Nothing that a turn does ever leads here, and a turn still gives nothing back.

### What this does not protect from

- The platform keeps an access that a server gave to the vendor's program for this person. It gives it only to that unmodified program, in this person's own sessions.
- The agent is the same user of the machine. It can read the access, and use it past the rules until it ends.
- Calls do not pass the gateway. The audit log has them as the harness reports them, after the call and marked `via: harness`. A machine that was tampered with could leave one out, and a call that the agent makes by itself with the access is not seen at all.
- Signing out, removing the connector and leaving the organization delete what is stored at once, and the next turn gets nothing. A running machine loses its copy with the next turn. The server is not told, because the access belongs to a client that is not ours: an access that is out works until it ends. People can end it at the server, among their connected apps.
- If an answer to a renewal is lost on the way, the server may have ended the old token already. Then the person has to sign in again.
- After a sign-in was kept from a machine, two places have its refresh token. If the program there renews too, a server that detects this ends the sign-in. The dialog says so.

### Not chosen

- **Giving the whole entry to machines and taking the renewed one back.** Two sessions would renew with the same token, and a server that detects reuse ends both. A machine could also put another account in its place, on every turn.
- **One session at a time for each sign-in.** It is a way to live with the former, and nobody would understand why their second session waits.
- **Renewing it ourselves.** It would mean to speak as the vendor's client.

## Codex

Everything above holds for Codex too, tried with Codex 0.179.0. Its program is different in these points.

| | Claude Code | Codex |
| --- | --- | --- |
| Folder of terminals, SSH and editors | the one that turns use (`CLAUDE_CONFIG_DIR`) | one of its own (`CODEX_HOME`, `.codex-terminal` beside that of turns) |
| What turns take from it | settings and servers | servers and their sign-ins, nothing else |
| Servers of a repository | `.mcp.json` | `.codex/config.toml`, in the directory of the turn and those above it |
| Sign-in by hand | `claude mcp login <name>` | `codex mcp login <name> --no-browser` |
| Sign-in and renewal in the sign-in service | on a pseudo-terminal | `codex mcp login --no-browser` over pipes; `codex app-server` renews, without a login of Codex |
| Redirect address of a client of one's own | `http://localhost:<port>/callback` | the same, then `/` and a part that Codex derives from the address of the server |
| A new access during a turn | the CLI connects again | `config/mcpServer/reload` |

1. **Two folders, because Codex has one file.** `config.toml` holds the servers, and also the provider, the approvals and the address of the gateway with the token of the turn. A turn needs its own. The adapter reads the one of the person before each turn and writes the servers into the other. A file that Codex could not read counts as empty, and never fails a turn.
2. **Field by field.** Codex refuses its whole configuration when one server in it is wrong, so an entry is passed on only if all of it is understood. Left out are `default_tools_approval_mode`, `tools` and `required`: they would allow calls without the platform, or end the turn. Refused are `http_headers_helper`, `auth = "chatgpt"` (it gives the server the login of Codex), and `cwd` in a repository.
3. **The sign-ins of the person are lent.** A turn has copies for the servers that it uses, and Codex may renew one. After the turn, or before the next one if it had no end, a renewed copy takes the place of the original, unless the person signed in again meanwhile. A link to the one file does not work: Codex renews and then cannot write it.
4. **With a connector of the harness, Codex is never told `never`.** With this approval policy Codex calls the tools of MCP servers without any question, whatever `default_tools_approval_mode` says. So a turn that has such a connector runs with `untrusted` in Auto too. The adapter then answers each question by the rules, and nobody is asked about more than they say. Allow, ask and deny were tried in Plan, Ask and Auto.

5. **A client of one's own works too.** Codex ends its redirect address with the first 12 characters of the SHA-256 of the server's address, in base64url, so an application needs another address for Codex than for Claude Code. The form shows each. Codex looks for the client secret in its configuration only, also to renew, so the platform keeps it beside the entry.

What this does not do:

- A sign-in is kept from a machine with its client secret only if that is in a table of its own, `[mcp_servers.<name>.oauth]`, as Codex's documentation writes it. Otherwise it ends at the first renewal.
- If a terminal and a turn renew the sign-in to the same server at the same moment, a server that detects this may end it.
- A login to Codex that somebody made by hand in a terminal of an older runtime is not in the new folder. Turns never used it.
- `codex mcp add --url` starts a sign-in at once and waits for a browser on the machine. It can be stopped: the server is added already.

## Amendment of 2027-01-01: Antigravity

Tried with the real CLI (1.6.6, the supported version, and 1.6.7), a stand-in for the model and a stand-in MCP server that rotates refresh tokens. `antigravity-servers.live.test.ts` has all of it. The rules above hold; this is what differs.

| | Claude Code | Antigravity |
| --- | --- | --- |
| Servers of a person in the chat | yes | yes |
| One home for turns and terminals | yes, `CLAUDE_CONFIG_DIR` | servers and their sign-ins only |
| Sign-in to a server | `claude mcp login`, the address is pasted | the screen `/mcp`, a code is pasted |
| Connectors of the harness | yes | yes |
| An OAuth application of one's own | yes, with a port | yes, with the page of the vendor as its redirect address |
| A new access while a turn runs | yes | **no**, only before the CLI starts |
| Rules for tools in every mode | yes | yes, also for tools that a server gives to the agent directly |
| Tools that only read are known | yes | **no**, the CLI does not tell. All count as writing |
| A Google account of the machine as the sign-in of a server (`authProviderType`) | | **no**, refused with the reason |

1. **The servers stay in the HOME of the person, and turns read them there.** The CLI has no documented variable for its folder, `.gemini` in HOME. A turn puts the platform's login, hooks and permissions into that folder and takes them out again, so sharing all of it would sign people out of their own program and run the platform's hooks in their terminals. So the adapter reads `~/.gemini/config/mcp_config.json` and writes what the turn uses into the turn's own file, as for Claude Code. Settings, skills and the login of the two stay apart.
2. **There is one file with sign-ins to servers.** In the home of a turn it is a link to the one of the person. The CLI follows it and locks the file behind it: a turn and a terminal that started together with an access that had ended renewed it once.
3. **Nothing is read from a HOME inside of the session's repository.** Otherwise a repository could bring servers that count as the person's.
4. **The vendor's program signs in, on its screen.** There is no command for it: the documentation names `/mcp`, the server, `Authenticate`, and a code to paste. The sign-in service does that on a pseudo-terminal, with the home of this one server. Before the first use the program shows its terms of service with a box that lets Google use what people type. The service goes on and leaves the box empty; the dialog says so before it starts. The page of Antigravity at the end shows a code, so the person pastes that and not an address. A new version of the CLI can change these screens. Then the sign-in fails with "did not get to the sign-in in time", and nothing else does.
5. **The access is given as a header** in the configuration of the turn, which is deleted after it. The CLI takes it once: when the file changed while a prompt ran, calls went on with the old access and ended with `Unauthorized`. So the adapter asks the server before it starts the CLI, and gets another access if this one is refused. When it ends later, the connector is reported as missing, with the reason, until the next message.
6. **Tools that the agent calls directly are held too.** A server can mark a tool with `antigravity/alwaysLoad`. Then its name is `mcp_<server>_<tool>` and not an argument of `call_mcp_tool`. The adapter finds the server in it. If two servers fit, or none, the call is refused. Before this amendment such a tool was taken for one of the CLI's own, so the rules for its server did not apply.
7. **An application of one's own** is registered with the redirect address `https://antigravity.google/oauth-callback`. The CLI always uses it and has no setting for another, so there is no port, and several people can sign in at once. It gets `oauth.clientId` and `oauth.clientSecret` of the server, and keeps both in the sign-in, from which it renews. It has no setting for scopes either: `scopes` and `scope` changed nothing in the address. The sign-in service adds them to the address that the person opens. Where a server registers nobody, the CLI says only `Unauthorized`, and after a code that was not taken it does not say why. So the words for these two failures name both causes.
8. **Renewal** opens a conversation without a message in the sign-in service, for which the program renews what is over. No model is asked.

### What this does not protect from, beside the above

- The CLI does not use a proxy for addresses of its own machine. The sign-in service refuses such an address of a server before it starts the program. What the metadata of a public server names could still lead there, where only services that want a token listen.
- To keep a sign-in from a machine, the CLI has to have the server with its address, or with a client of one's own. Servers with headers are listed with the reason why they cannot be kept.

### Not chosen

- **Linking the whole `.gemini` folder**, for the reason in 1.
- **The file with sign-ins for connectors.** It is the person's. The CLI would renew with it in time, if it were told an address on the machine to renew at, which worked in a trial. That means to answer as the server's authorization server. It is the way to get a new access during a turn, if that is needed.
