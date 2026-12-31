# 0039 · SSH ends at the control plane, and the runtime does the work

**Status:** accepted · 2026-12-30 · builds on [0018](0018-remote-access-relay.md)

**Context.** People want their own editor and terminal on the machine of a session, in one click. The providers' SSH is no way to do it: a tunnel outlives its grant on Daytona and survives the removal of a firewall rule on EC2, Railway has none that fits, and it would open the machines to the internet.

**Decision.**

1. **The api has an SSH server** (`YOKE_SSH_URL`, `apps/api/src/access/ssh`, with the library `ssh2`). It runs nothing itself. Each process, file transfer and forwarded port is a connection that the runtime opens to the api, through the hub and the relay of 0018. So SSH works at every provider, no machine takes connections, and everything that ends a terminal ends SSH too.
2. **A login is a grant of the kind `ssh`**, and what happens in it are grants of the kinds `exec` and `port` that point to it. When it ends, by its expiry, a click, a setting, the machine or the person's rights, all of them are cut and the SSH connection is closed.
3. **Two ways to log in.**
   - **A name that is the secret**, for the button: `POST …/sessions/:id/ssh` answers with a user name of 160 random bits. Only its hash is stored. It works until the grant ends, for as many connections as an editor makes, and ends with the sign-in that asked for it. There is nothing to install or to set up, and a link can carry it, which is what makes one click possible.
   - **A key of the person** (Settings → SSH keys): the user name is the ID of the session. Each connection gets a grant of its own. Removing the key cuts whoever is logged in with it.
4. **What it can do:** a shell, commands with separate output, errors and exit codes, SFTP, and forwarding ports of the machine to the person's computer (`-L`), where the rules for ports allow it. Forwarding from the machine to the person's computer (`-R`), agent forwarding and X11 are refused: with them the machine, where an agent runs, could reach the person's computer or use their keys.
5. **Everything starts in the directory of the session**, which is the repository when there is one, with the environment of a terminal: no login of a harness and no token.
6. **The host key follows from `YOKE_SESSION_SECRET`.** It is the same after an upgrade and for every api process. The web app shows its fingerprint.
7. **Settings:** `access.sshEnabled` (on), besides `access.terminalEnabled`, which SSH needs too, and `access.maxGrantSeconds`. Its default goes from one hour to eight, because an editor that is thrown out every hour is of little use.

**Alternatives.** _A program on the person's computer that speaks our protocol:_ needs an installation on each computer. _`sshd` in the machine, reached through the relay:_ depends on the image, needs keys in the machine, and its processes would escape the cut. _Only keys:_ no first click without a visit to the settings.

**Consequences and limits.**

- One more public port: 2222/tcp on the hosted machine. The library parses input of strangers before anybody logged in. A connection has 20 seconds from its first packet to its login, and 12 attempts. At most 100 wait for that at a time; one more takes the place of the oldest, so that strangers who only hold connections open do not keep people out. A connection that ends is closed after a second, also when the other side does not hang up. There is no limit for each address, because the network of rootless containers can hide it.
- A channel is accepted before the machine is asked. OpenSSH sends the input right behind its request, and `ssh2` drops what comes before the answer: the script of an editor was lost that way.
- **Why a name is enough without a key.** 160 random bits cannot be guessed: at a million tries a second for a year the chance is about 2 in 10^35. What remains is a name that leaks from the person's own computer, where editors write it to their logs. A key in addition would not need the name at all, and nobody without one could use the button. So a key stays the other way in, for who wants no such name; an installation that wants to allow only keys needs a setting that does not exist yet. The api writes the name to no log, and the database has only its hash.
- The name is a password. Programs show it in their title bar and keep it in their history. That is why it ends with the sign-in, at the latest after `access.maxGrantSeconds`, and can be ended in the session's details.
- What somebody types into a shell counts as activity and keeps the machine awake. The traffic of an editor does not, because editors never stop talking, so a machine can pause under an open editor. A message wakes it, and the editor connects again only with a new click or a key.
- An editor installs its own server program in the machine at the first connection, which needs outbound internet access there.
- Recorded are logins, ends and byte counts, with the kind of what was opened. Commands and file names are not.
