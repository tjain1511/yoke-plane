# Architecture Decision Records

One file per decision that is expensive to reverse. Format: context, decision, alternatives considered, consequences. Add a record in the same change that makes the decision real. A record keeps what was decided and measured then; where a later one changes it, both say so, and the third column here does too. Every record without a note is in force as written. The number 0044 was not used.

| # | Decision | Changed by |
| --- | --- | --- |
| [0001](0001-typescript-monorepo.md) | TypeScript monorepo with pnpm workspaces | |
| [0002](0002-server-stack.md) | Fastify, zod contracts and Kysely on the server | |
| [0003](0003-postgres-as-queue-and-store.md) | PostgreSQL as the only store, including the job queue | |
| [0004](0004-tenancy-repository-plus-rls.md) | Tenancy enforced in repositories and by row-level security | |
| [0005](0005-in-vm-runtime-dials-out.md) | An in-VM runtime that dials out, instead of provider exec | |
| [0006](0006-controller-owns-clocks.md) | The controller owns idle and lifetime clocks | [0050](0050-machines-without-messages.md) adds waking and pausing by a person |
| [0007](0007-history-replay.md) | Continuity by replaying retained messages | |
| [0008](0008-harness-auth-modes.md) | Harness adapters declare permitted authentication modes | |
| [0009](0009-own-ui-system.md) | A custom component system on CSS variables | **superseded** by [0014](0014-ui-on-radix-tailwind.md) |
| [0010](0010-sse-for-browser-streams.md) | Server-sent events for browser streams | |
| [0011](0011-envelope-encrypted-secret-store.md) | Envelope-encrypted secret store behind an interface | [0017](0017-dynamic-secret-sources.md) adds sources |
| [0012](0012-connector-gateway.md) | One session-scoped MCP gateway for all connectors | [0015](0015-gateway-token-and-stdio-placement.md) and [0016](0016-oauth-for-connectors.md) refine it; amended 2027-01-02: what a new name changes |
| [0013](0013-chat-ui-on-assistant-ui.md) | Chat surface built on assistant-ui primitives, styled with our tokens | [0014](0014-ui-on-radix-tailwind.md) allows UI libraries |
| [0014](0014-ui-on-radix-tailwind.md) | UI built on Radix primitives, Tailwind and our theme tokens | |
| [0015](0015-gateway-token-and-stdio-placement.md) | Gateway address, per-turn tokens, and stdio connectors run on the gateway | |
| [0016](0016-oauth-for-connectors.md) | OAuth sign-in for connectors, renewed under a row lock | |
| [0017](0017-dynamic-secret-sources.md) | Secret sources read for every turn, and a credential endpoint in the machine | [0042](0042-connections.md) extends it |
| [0018](0018-remote-access-relay.md) | Terminals and ports are relayed by the api, which can cut them | [0030](0030-typing-into-a-terminal-far-away.md), [0038](0038-ports-in-one-click.md), [0039](0039-ssh-through-the-control-plane.md) and [0040](0040-desktop-of-a-machine.md) extend it |
| [0019](0019-extractive-restore-summary.md) | The restore summary is an extract, not written by a model | |
| [0020](0020-single-instance-hosted-control-plane.md) | A hosted control plane on one machine: Caddy, a generated Dex administrator, secrets made on the machine | amended 2026-12-31: sign-in with Google |
| [0021](0021-model-choice.md) | Models are listed by the adapter, chosen per session and fixed per turn | |
| [0022](0022-auto-by-default.md) | Sessions run tools without asking by default | amended 2027-01-01: connectors ask by their rules in every mode |
| [0023](0023-reported-cost-and-limits.md) | Cost is reported or computed, limits only as the CLI reports them | the part about limits is **superseded** by [0029](0029-live-limits.md) |
| [0024](0024-pages-of-ports.md) | Ports open as pages at a host name of their own | points 1 to 4 changed by [0038](0038-ports-in-one-click.md) |
| [0025](0025-git-credentials-on-demand.md) | Git in a machine asks for its credential each time; a GitHub App, a personal token or a public address | [0036](0036-several-repositories.md): several repositories |
| [0026](0026-from-a-repository-to-a-pull-request.md) | The machine commits and pushes, the control plane opens the pull request; GitLab as a second host | one point changed by [0035](0035-commands-for-the-agent.md) |
| [0027](0027-cost-budgets.md) | Budgets for money are checked twice and may be overshot by what runs | |
| [0028](0028-images-in-postgresql.md) | Images of messages are kept in PostgreSQL behind a small interface, and fetched by the runtime | |
| [0029](0029-live-limits.md) | The vendor is asked for the limits of a plan when somebody opens them | |
| [0030](0030-typing-into-a-terminal-far-away.md) | Terminals: a window from the screen to the shell, coming back after a break, keys shown before their echo | |
| [0031](0031-activities-next-to-the-agent.md) | Subagents and background commands are activities that keep their turn open | two points changed by [0051](0051-background-work.md) |
| [0032](0032-harness-sign-in.md) | Subscriptions are connected by running the vendor's own sign-in in a service of its own | |
| [0033](0033-models-of-antigravity.md) | Antigravity's models are a list of ours, and its own records say which one answered | names and subagents changed by [0034](0034-antigravity-over-acp.md) |
| [0034](0034-antigravity-over-acp.md) | Antigravity runs over the Agent Client Protocol: images, approvals, subagents, limits | one point changed by [0051](0051-background-work.md) |
| [0035](0035-commands-for-the-agent.md) | `gh pr create` works in a machine without the program: the control plane opens the pull request | |
| [0036](0036-several-repositories.md) | A session has a list of repositories, and a setting says whether git reaches only those | |
| [0037](0037-workspace-viewers.md) | Files, history and outputs: bounded questions to the machine, copies of artifacts in the control plane | |
| [0038](0038-ports-in-one-click.md) | Ports are found by the runtime, opened in one click, and shared by a name; certificates at the first visit | |
| [0039](0039-ssh-through-the-control-plane.md) | SSH ends at the control plane; the runtime runs the processes, files and ports | amended 2026-12-31: points 8 and 9 |
| [0040](0040-desktop-of-a-machine.md) | The desktop of a machine: VNC over the runtime's own connection, installed when somebody opens it | [0049](0049-shared-session-browser.md) and [0052](0052-taking-the-browser-of-a-session.md) extend it |
| [0041](0041-skills.md) | Skills are neutral records with versions, written for each harness in its own format at every turn | the part "Plugins" is **superseded** by [0047](0047-plugins.md) |
| [0042](0042-connections.md) | Connections: sessions reach AWS and Vault by the identity of the installation, and what a turn got ends with it | amended 2027-01-01: points 12 to 16; [0043](0043-private-networks.md) extends it |
| [0043](0043-private-networks.md) | Private networks: machines borrow an address of a WireGuard server while they are awake | |
| [0045](0045-harness-versions.md) | A harness version of a provider profile is an exact one or the latest | |
| [0046](0046-removing-provider-profiles.md) | A deleted provider profile is removed after its provider was cleaned up | |
| [0047](0047-plugins.md) | Plugins are copied, shown and agreed to; one hook runner on the machine, which can refuse but never allow | |
| [0048](0048-previews-and-vendor-artifacts.md) | Previews of files run apart from the product; the product hosts no artifacts and has no public links | the part about artifacts of vendors is **open**: the owner decides |
| [0049](0049-shared-session-browser.md) | One visible browser shared by the agent and Desktop | [0052](0052-taking-the-browser-of-a-session.md) extends it |
| [0050](0050-machines-without-messages.md) | People wake, start and pause a machine without a message; clearing starts a new conversation of the harness and deletes nothing | |
| [0051](0051-background-work.md) | Background work: read and ended from outside of its agent; no message waits for it or ends it; a process for each turn stays | |
| [0052](0052-taking-the-browser-of-a-session.md) | A person takes the browser of a session, hands it back, and is asked for by the agent | |
| [0053](0053-mcp-servers-of-the-harness.md) | MCP servers that a person adds to the harness on the machine work in chats; those of a repository are offered. Connectors that the harness connects to, with one sign-in per person | |
| [0054](0054-settings-of-a-repository.md) | A repository does not configure the harness: not where the login goes, what runs unasked, or what is allowed | |
| [0055](0055-delay-on-the-way-to-a-machine.md) | The delay on the way to a machine: measured in parts, a near region by default, no slow start after a pause; what was not built, with its gain and cost | |
| [0056](0056-deleting-sessions.md) | Deleting a session: gone for everybody at once, its machines before its content, and a skeleton that stays for usage and the audit log | |
| [0057](0057-values-on-the-whole-machine.md) | The values of a session on its whole machine: a file in memory, renewed and taken away while it runs, gone before it sleeps; a `GITHUB_TOKEN` from the owner's connection by default | Amends 0017, 0025 |
| [0058](0058-servers-of-plugins.md) | The MCP servers of a plugin: they come with it, are shared with what is there, and cannot be taken away while it is there | Amends 0047 |
