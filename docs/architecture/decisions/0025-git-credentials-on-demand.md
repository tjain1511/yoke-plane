# 0025 · Git in a machine asks for its credential each time

**Status:** accepted · 2026-12-29 · asked for by the owner · builds on [0005](0005-in-vm-runtime-dials-out.md), [0011](0011-envelope-encrypted-secret-store.md), [0016](0016-oauth-for-connectors.md)

**Context.** People want sessions to work in their own GitHub repositories, private ones too, and to push from there. A machine is untrusted: whatever is written to it, or into the environment of a turn, can be read by the agent and by everything the agent runs. A token in the clone address or in `.git/config` stays on the disk for as long as the machine lives, and longer in a snapshot.

**Decision.**

- **Git asks, the control plane answers.** The runtime sets up a git credential helper for the session. When git needs to sign in, the helper asks the runtime over a socket that only the session's user can open, and the runtime asks the api over the connection that it has anyway (`git.credentials.request`). The api looks up everything anew: the session and its machine are live, the address is the session's one repository, its owner is still a member with the right, the account is connected, the settings allow it. The answer goes to git through a pipe. It is in no file, no address, no configuration and no environment, and the runtime takes it out of whatever the harness prints.
- **Three ways to sign in, one path afterwards.** (a) A **GitHub App** of the organization or of the installation: people authorize it, and the platform holds a token of the person that ends after hours, with a refresh token. A machine never gets that one, but one made from it for the single repository. (b) A **fine-grained personal access token** that somebody pastes, for installations without an App. (c) A **public repository by address**, without any account. After that a session has a repository, and nothing else in the product knows which way it was.
- **The clone belongs to the turn.** The runtime clones before the harness starts, as part of the first turn on a machine, and says so in the transcript. When it fails, the turn fails with the reason; the next message tries again. A session is never stranded by it.
- **A new machine clones again**, at the branch where the session was. If that branch was never pushed, at what was asked for. What was not pushed is lost, and the transcript says so.
- **Partial clones** without the content of old versions (`--filter=blob:none`): all history, little to transfer. Git fetches old content when it is asked for.
- **Behind a neutral contract.** `packages/git-hosts` has one interface with GitHub as its only implementation. Tables, events and the API name a host; GitHub Enterprise Server works by its address.
- **The App lives in its own table**, not in the settings registry: it has a secret, and settings are readable. What is allowed (hosts, personal tokens, public addresses, owners) are ordinary settings with scopes and locks.

**Alternatives.** _A token in the environment or the clone address:_ simple, and what most products do; every process of the machine then has it for its whole life. _Deploy keys:_ one per repository, made by an administrator of the repository, and not the person who pushes. _Installation tokens of the App, signed with its private key:_ commits and pushes would be the App's, and the platform would have to check itself what each person may reach; tokens of the person get exactly their rights. They also need the private key, so the platform never asks for it. _An OAuth App instead of a GitHub App:_ its tokens reach every repository of the person and do not end. _Cloning in the worker and copying the files:_ private code would pass through the control plane, and pushing would still need a credential.

**Consequences.** Git works in the harness, in the terminal and in scripts for the whole session, without setup. The api must be reachable when git signs in; without it, fetching and pushing fail while everything else goes on.

What runs in the machine can ask as git does. It then gets a token for that repository, which works for up to eight hours at GitHub, also after the session. Disconnecting the account ends it at once. A pasted token cannot be narrowed: a machine gets it as it is. [security.md](../security.md#git) has the details.

A partial clone needs the credential for old content too, so some commands about the history fail once an account is disconnected. Submodules from other private repositories cannot be cloned. Pushing changes of `.github/workflows` needs a permission that the App is not asked for.
