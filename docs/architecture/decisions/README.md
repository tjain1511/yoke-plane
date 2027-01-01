# Architecture Decision Records

One file per decision that is expensive to reverse. Format: context, decision, alternatives considered, consequences. Status is `accepted` unless a later record supersedes it. Add a record in the same change that makes the decision real.

| # | Decision |
| --- | --- |
| [0001](0001-typescript-monorepo.md) | TypeScript monorepo with pnpm workspaces |
| [0002](0002-server-stack.md) | Fastify, zod contracts and Kysely on the server |
| [0003](0003-postgres-as-queue-and-store.md) | PostgreSQL as the only store, including the job queue |
| [0004](0004-tenancy-repository-plus-rls.md) | Tenancy enforced in repositories and by row-level security |
| [0005](0005-in-vm-runtime-dials-out.md) | An in-VM runtime that dials out, instead of provider exec |
| [0006](0006-controller-owns-clocks.md) | The controller owns idle and lifetime clocks |
| [0007](0007-history-replay.md) | Continuity by replaying retained messages |
| [0008](0008-harness-auth-modes.md) | Harness adapters declare permitted authentication modes |
| [0009](0009-own-ui-system.md) | A custom component system on CSS variables (superseded by 0014) |
| [0010](0010-sse-for-browser-streams.md) | Server-sent events for browser streams |
| [0011](0011-envelope-encrypted-secret-store.md) | Envelope-encrypted secret store behind an interface |
| [0012](0012-connector-gateway.md) | One session-scoped MCP gateway for all connectors |
| [0013](0013-chat-ui-on-assistant-ui.md) | Chat surface built on assistant-ui primitives, styled with our tokens |
| [0014](0014-ui-on-radix-tailwind.md) | UI built on Radix primitives, Tailwind and our theme tokens |
| [0015](0015-gateway-token-and-stdio-placement.md) | Gateway address, per-turn tokens, and stdio connectors run on the gateway |
| [0016](0016-oauth-for-connectors.md) | OAuth sign-in for connectors, renewed under a row lock |
| [0017](0017-dynamic-secret-sources.md) | Secret sources read for every turn, and a credential endpoint in the machine |
| [0018](0018-remote-access-relay.md) | Terminals and ports are relayed by the api, which can cut them |
| [0019](0019-extractive-restore-summary.md) | The restore summary is an extract, not written by a model |
| [0020](0020-single-instance-hosted-control-plane.md) | A hosted control plane on one machine: Caddy, a generated Dex administrator, secrets made on the machine |
| [0021](0021-model-choice.md) | Models are listed by the adapter, chosen per session and fixed per turn |
| [0022](0022-auto-by-default.md) | Sessions run tools without asking by default |
| [0023](0023-reported-cost-and-limits.md) | Cost is reported or computed, limits only as the CLI reports them (limits superseded by 0029) |
| [0024](0024-pages-of-ports.md) | Ports open as pages at a host name of their own |
| [0025](0025-git-credentials-on-demand.md) | Git in a machine asks for its credential each time; a GitHub App, a personal token or a public address |
| [0026](0026-from-a-repository-to-a-pull-request.md) | The machine commits and pushes, the control plane opens the pull request; GitLab as a second host |
| [0027](0027-cost-budgets.md) | Budgets for money are checked twice and may be overshot by what runs |
| [0028](0028-images-in-postgresql.md) | Images of messages are kept in PostgreSQL behind a small interface, and fetched by the runtime |
| [0029](0029-live-limits.md) | The vendor is asked for the limits of a plan when somebody opens them |
| [0030](0030-typing-into-a-terminal-far-away.md) | Terminals: a window from the screen to the shell, coming back after a break, keys shown before their echo |
| [0031](0031-activities-next-to-the-agent.md) | Subagents and background commands are activities that keep their turn open |
| [0032](0032-harness-sign-in.md) | Subscriptions are connected by running the vendor's own sign-in in a service of its own |
| [0033](0033-models-of-antigravity.md) | Antigravity's models are a list of ours, and its own records say which one answered |
| [0034](0034-antigravity-over-acp.md) | Antigravity runs over the Agent Client Protocol: images, approvals, subagents, limits |
| [0035](0035-commands-for-the-agent.md) | `gh pr create` works in a machine without the program: the control plane opens the pull request |
| [0036](0036-several-repositories.md) | A session has a list of repositories, and a setting says whether git reaches only those |
| [0037](0037-workspace-viewers.md) | Files, history and outputs: bounded questions to the machine, copies of artifacts in the control plane |
| [0038](0038-ports-in-one-click.md) | Ports are found by the runtime, opened in one click, and shared by a name; certificates at the first visit |
| [0039](0039-ssh-through-the-control-plane.md) | SSH ends at the control plane; the runtime runs the processes, files and ports |
| [0040](0040-desktop-of-a-machine.md) | The desktop of a machine: VNC over the runtime's own connection, installed when somebody opens it |
| [0041](0041-skills.md) | Skills are neutral records with versions, written for each harness in its own format at every turn |
| [0042](0042-connections.md) | Connections: sessions reach AWS and Vault by the identity of the installation, and what a turn got ends with it |
| [0043](0043-private-networks.md) | Private networks: machines borrow an address of a WireGuard server while they are awake |
| [0045](0045-harness-versions.md) | A harness version of a provider profile is an exact one or the latest |
| [0046](0046-removing-provider-profiles.md) | A deleted provider profile is removed after its provider was cleaned up |
| [0047](0047-plugins.md) | Plugins are copied, shown and agreed to; one hook runner on the machine, which can refuse but never allow |
| [0048](0048-previews-and-vendor-artifacts.md) | Previews of files run apart from the product; the product hosts no artifacts and has no public links |
| [0049](0049-shared-session-browser.md) | One visible Firefox shared by the agent and Desktop |
| [0050](0050-machines-without-messages.md) | People wake, start and pause a machine without a message; clearing starts a new conversation of the harness and deletes nothing |
| [0051](0051-background-work.md) | Background work: read and ended from outside of its agent; no message waits for it or ends it; a process for each turn stays |
| [0052](0052-taking-the-browser-of-a-session.md) | A person takes the browser of a session, hands it back, and is asked for by the agent |
| [0053](0053-mcp-servers-of-the-harness.md) | MCP servers that a person adds to the harness on the machine work in chats; those of a repository are offered |
