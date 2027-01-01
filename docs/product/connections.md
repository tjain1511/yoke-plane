# Connections

What sessions can reach without anybody pasting a key: AWS, a Vault, private networks, and values that are kept here. How they work is in decisions [0042](../architecture/decisions/0042-connections.md) and [0043](../architecture/decisions/0043-private-networks.md); how to set each kind up is in [setup.md](../development/setup.md). The code is in `apps/web/src/features/secrets`.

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

**Connections** beside the message box lists what every session of the project gets, with a box for each, and what can be added. The same is in the session panel, where a change counts from the next turn on. Nobody can leave out a connection of the organization that sessions need.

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
