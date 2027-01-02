# 0057 · The values of a session on its whole machine, and a GITHUB_TOKEN by default

**Status:** accepted · 2027-01-02 · amends [0017](0017-dynamic-secret-sources.md) and [0025](0025-git-credentials-on-demand.md)

**Context.** The values of connections existed only in the processes of a turn. A person who opened a terminal, connected with SSH or used an editor on the machine had none of them: no keys for AWS, no variable, and no `GITHUB_TOKEN` although their GitHub account was connected, so private packages could not be installed. The owner of the product asked for the connections and variables of a session to be available on the whole machine, and for a `GITHUB_TOKEN` from the GitHub connection without setting anything up.

The rule so far was: secrets are references, resolved for each turn, injected into a minimal environment, never at machine creation, never logged. This decision changes the middle of it. They are still references, never given to a provider and never logged. They are resolved for the session while its machine runs.

## What changes for security

| | Before | Now |
| --- | --- | --- |
| When values are on the machine | While a turn runs | While the machine runs |
| Who can read them | The agent during its turns, and whoever was on the machine at that moment | The agent, and everybody who may open the machine, at any time it runs. Where `access.adminsMayOpen` is on, that includes administrators |
| What a program that somebody left running can read | The values of a turn, when one runs | The values of the session |
| Credentials of Vault and keys of AWS | Made for a turn, ended with it | Made for the machine too, ended when it sleeps or a right ends |
| The token of a GitHub connection | The api only. Machines got one for a repository | On the machine, with all that it reaches |

The boundary stays the machine of one session. Within it there never was one between the agent and a person: they are the same user. An organization that does not want this locks `secrets.availability` to `turn` and `git.machineToken` off, and has what 0017 describes.

## Decision

**1. Delivery.** The runtime says in `hello` that it can hold values. The api then sends `environment.set` over the channel that the runtime opened: all values of the session at once, with their ends. Nothing is in the user data, variables, images or labels of a provider. Nothing is written to the database but when a machine got values, and the audit log has names (`machine_environment.deliver`, `machine_environment.remove`).

**2. On the machine** the values are in the memory of the runtime, in the environment of the shells it starts, and in one file:

- It is on a file system in memory (`/dev/shm`, `/run/user/<uid>` or `/tmp`, whichever is one), mode 0600 in a directory of mode 0700. It is replaced as a whole, so nobody reads half of it. Without such a file system there is no file, and only new shells of the platform have values.
- Shells find it through a line in `~/.bashrc`, the login profile and `~/.zshenv`, and through `BASH_ENV` and `ENV`. That line leads to a script that only says where the file is.
- `bash` and `zsh` look again before each command, so an open terminal has a new value without being opened again. `dash` and `busybox` read it at their start.
- SSH commands without a terminal, and what an editor over SSH starts, get the environment from the runtime, which is also the SSH server's other end.
- A variable that somebody sets by hand in a shell stays as they set it until its value changes at the source.

A file on disk, `/etc/environment` and PAM were rejected: they stay when a machine sleeps, or need root. Putting values only in the environment of new shells was rejected because nothing could renew or remove them.

**3. Kept valid.** The api reads a source again two minutes before its values end, or after two thirds of a shorter life; a stored secret of a Vault every 15 minutes; and everything when the machine wakes. A source that does not answer leaves its last values on the machine for about seven minutes of retries, as far as they have not ended, and then they go. A turn never has them: it starts without a connection that fails, as before. The api compares first what should be there with what is, without opening a credential, so looking often costs little.

A running program cannot be given another environment. For the two credentials that end most often there is a way that needs none:

- **AWS:** besides the plain variables, a profile (`yoke`, and the default) that asks the runtime for current keys at every use (`credential_process`). Plain `AWS_…` variables win over a profile in every SDK, so a program that runs for hours uses `AWS_PROFILE=yoke` without them, or a connection that is given as "Fetched by AWS programs". Somebody's own `~/.aws/config` is left alone and wins.
- **git:** a helper that reads the file at every use. The narrower credential for the repositories of the session stays first ([0025](0025-git-credentials-on-demand.md)), and the token is for the others at that host.

When a sign-in has ended, the variables go, and a person at a shell reads one line that says where to sign in again. Scripts are not told, so their output stays clean.

**4. Taken away.** Removing a binding, disabling or changing a connection, ending a sign-in, disconnecting GitHub, leaving the organization, another role and a changed setting send a notification in their own transaction. The api works out the set anew and sends it: gate 3 asserts less than two seconds. The api's poll covers a lost notification. Values that end are removed by the runtime itself, and all of them after 15 minutes without the control plane, because then nobody could say that a right has ended. Credentials that can be revoked are revoked, as for turns.

**5. Sleep.** A provider may write memory to a disk when it pauses a machine. So the values go first: the api sends an empty set, the runtime removes them and says so, and only then the worker pauses. It waits five seconds at most, because a runtime that hangs must not keep a machine running; that is logged. After a wake the runtime removes what it has before anything else, and a terminal that is opened waits up to eight seconds for the new values.

**6. `GITHUB_TOKEN` and `GH_TOKEN`** are given when the owner of the session has a GitHub connection, also to turns. The token is the one of the connection: the access token of the App for that person, which ends after eight hours and is renewed, or the token that they pasted. The refresh token never leaves the api.

It reaches what the connection reaches, which is more than the repositories of the session. A narrower one was considered: the App can limit a token to repositories of one owner. It would not install a private package of another organization or clone a second private repository, which is what was asked for. So the token is given as it is or not at all, and the page says what it reaches. It is withheld where somebody narrowed the repositories of sessions (`git.repositoryAccess` set to `selected`, or owners in `git.allowedOwners`), since it would pass by that rule unseen. `selected` as the untouched default is not such a rule.

A binding that sets one of the two names wins, and then the other is not set either. `git.machineToken` turns it off for a person, project or organization, and a switch in the panel for one session. There is no switch for each binding: leaving one out of a session, or `secrets.availability`, was enough.

## What it does not protect from

- **The agent and every program of that user** can read the file, and the environment of each other through `/proc`. Values are never in arguments of commands.
- **Copies.** What somebody writes to a file, or a program keeps, stays. A shell that is open when a machine sleeps with its memory keeps its environment in that memory, and so in the provider's snapshot, until the values end or it runs the next command.
- **root on the machine, and the provider,** can read its memory. Memory can also be swapped to disk where a machine has swap.
- **GitHub Packages for npm** may need a classic token with `read:packages` and an `.npmrc` that names `${GITHUB_TOKEN}`. The product does not write that file.
- **Renewing the token of the App ends the one before it.** Every machine of the person gets the new one within one poll; a program that holds the old one has to read it again.

## Machines and runtimes from before

They do not say that they can hold values, and get nothing outside of turns until the session has its next machine. The panel says so. Their turns get `GITHUB_TOKEN` at once, because that needs nothing new of them.
