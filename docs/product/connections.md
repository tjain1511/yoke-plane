# Connections

What sessions can reach without anybody pasting a key: AWS, a Vault, private networks, and values that are kept here. How they work is in decisions [0042](../architecture/decisions/0042-connections.md) and [0043](../architecture/decisions/0043-private-networks.md); how to set each kind up is in [setup.md](../development/setup.md). The code is in `apps/web/src/features/secrets`.

## Where the values are

On the whole machine of the session, while it runs: in the agent's turns, in the terminal, over SSH also for single commands, in the terminals and tasks of an editor, and in what runs in the background. Nothing has to be started again after a change: an open `bash` or `zsh` has it with its next command. A program that already runs keeps what it read.

- **Keys that end are replaced before they do.** For a program that runs for hours, give the AWS connection as "Fetched by AWS programs", or use the profile: `aws --profile yoke …`.
- **When a sign-in has ended**, its variables go, and the next prompt says where to sign in again.
- **Everybody who may use the machine can read the values,** and so can the agent. They are in its memory only, and go before it sleeps.
- **Where connections are available** (`secrets.availability`), under **Rules and limits**, keeps them to turns, for a person, a project or the organization, and can be locked.
- A machine that was made before this existed has them only in turns. The panel says so; the next machine of the session has them everywhere.

## GITHUB_TOKEN

Whoever has connected GitHub has `GITHUB_TOKEN` and `GH_TOKEN` in their sessions, without adding a connection: for `gh`, scripts, private packages, and `git` with other private repositories. It is the token of that connection, so it can do **what the connection may do for that person, in every repository it reaches**, and not only in those of the session. Connect GitHub with an App or a token that can do no more than sessions should.

- The switch for all your sessions is under **Settings → Connections**, the one for a session in its panel under **Connections**. Administrators can decide it with **GITHUB_TOKEN on machines** (`git.machineToken`).
- A connection that sets one of the two names wins, and then the token of GitHub is not there at all.
- Sessions go without it where a rule limits which repositories they reach.
- For npm with GitHub Packages put `//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}` into `.npmrc`. The token needs the right to read packages, which GitHub gives to classic tokens (`read:packages`) and not to every other kind.

## When one does not work

A connection is a convenience unless somebody says otherwise. A sign-in that expired, a role that cannot be assumed, a Vault or a server that does not answer never stops a chat by itself.

| Where | What it says |
| --- | --- |
| Conversation | One line before the answer: "Started without the connection Staging: its AWS sign-in has expired." Again only when the reason changes, and one line when it works again |
| Beside that line | **Sign in again** for whoever signed in, **Open connection** for others who may change it, "Ask an administrator to look at it." for everybody else |
| Agent | A note with each message while it is missing, with the reason, so that it can say so instead of failing on a missing key. Commands such as `/compact` go without the note |
| Session panel | A warning sign at **Connections**, the reason at each of them, and a dot at the button of the panel whose tooltip has the same |
| Settings → Connections | "Failing since …, affecting N sessions" |

**Sessions need this connection**, on its page, is for the other case: work that is pointless or harmful without it. Turns then do not start until it works again, with the same reason and the same way to help. It is off for every kind, also for private networks. The rule **When a connection does not work** (`connections.whenUnavailable`) can decide it for an organization or a project, and can be locked.

## Leaving one out

**Connections** beside the message box lists what every session of the project gets, with a box for each, and what can be added. The same is in the session panel, where a change is on the machine within seconds. Nobody can leave out a connection of the organization that sessions need.

## Sign-ins that end

Where AWS says when a sign-in ends, the page, the list and both choices show it ("sign-in expires in 2 hours"). Whoever signed in sees a line above every page from 15 minutes before the end, and after it, with **Sign in again**. **Not now** puts it away until the next change.

AWS does not always say it: a login that renews itself ends together with the session in the access portal, and when that is, it does not tell. Such a login is found to have ended when a turn first asks for keys.

## The neighbours

The same lines and notes are used for everything else that a session is given. None of it stops a turn.

| What | When it is missing |
| --- | --- |
| Skill, plugin | Disabled, or the machine could not get it, or it arrived damaged |
| Connector | Its sign-in ended, or it was disabled. One that nobody ever signed in to is not news: the panel says it needs a credential |
| Git account | Disconnected, expired or revoked. A repository that was not cloned yet stays away and the agent starts in the empty workspace; one that is there stays, without access to the host |
