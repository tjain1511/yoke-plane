# Roadmap

Milestones are ordered so that each ends with something a person can use and each later one adds adapters or controls without changing the dashboard contract. Task-level tracking is in [../progress/tasks.md](../progress/tasks.md); what exists today is in [../progress/current-state.md](../progress/current-state.md).

## M0 · Foundations

Workspace, tooling, Compose stack, architecture documents, task tracker.

**Done when:** one command brings up PostgreSQL, api, worker, gateway, web and the development identity provider, all healthy; lint, typecheck, tests and build pass in a container; the architecture set and ADRs exist; a new agent can resume from `AGENTS.md`.

## M1 · Vertical slice, offline

Sign in, choose an organization, create a session on the fake harness and the local provider, chat with streaming, approve or decline a tool call, interrupt, watch idle pause and expiry, see the VM replaced and the conversation continue, read the audit trail.

**Done when:** that walk-through passes as an automated end-to-end test in containers with no network access beyond the stack, and tenant isolation tests pass for every table.

Epics: data model and tenancy · authentication and roles · session API and event stream · session controller and clocks · runtime and fake harness · local compute adapter · design system · app shell and chat UI · audit.

## M2 · First real harness and provider

Claude Code adapter (headless turns and live approval), Daytona adapter with capability flags, provider profile onboarding for Daytona, harness account connection, replay with a summary slot, per-turn secret injection, the session runtime image.

**Done when:** the M1 walk-through passes with Claude Code on Daytona under an explicit budget, cleanup is verified against Daytona's inventory, and no secret appears in logs, events or the VM's disk after a turn.

## M3 · Connectors

Connector catalogue (personal and shared), gateway with session binding, grants, policy (`allow`, `ask`, `deny`), approvals for connector tools, stdio connectors under a clean environment, denial events, dynamic secret sources (Vault path, AWS role) and the in-VM credential endpoint.

**Done when:** a previously unseen MCP server is registered in the dashboard and used from a session by two users with their own credentials; revocation blocks the next call; each user's calls use only their own account.

## M4 · The matrix

Codex and Antigravity adapters; EC2 and Railway adapters; onboarding flows for each provider; unsupported capabilities shown, not hidden.

**Done when:** all nine pairs run the walk-through or are rejected before launch with a stated reason.

## M5 · Settings and governance

Typed settings registry with platform, organization, project, user and session scopes; locks and caps; preview, audit and rollback; roles and member management; quotas and budgets with enforcement; usage records.

**Done when:** locks, caps, audit and rollback work the same through the UI and API, and a budget stops new sessions when reached.

## M6 · API, webhooks and automation

Public API with tokens and idempotency, signed inbound webhooks, outbound events, account round-robin, the external session-management MCP endpoint.

**Done when:** API retries, webhooks and account rotation pass their checks against the product, including duplicate deliveries and an empty account pool.

## M7 · Remote access and rollout gates

Web terminal, SSH and VNC relayed through the platform with immediate cut-off; reconciliation under injected failures; observability; the rollout gates from `AGENTS.md` (tenant isolation, secret handling, access revocation, budget enforcement, orphan cleanup) each backed by a test.

**Done when:** every gate has a passing automated check and cleanup after failures is verified against real providers.

## M9 · Models, modes and cost

Choosing the model, the reasoning effort and the permission mode in the chat; starting a chat without a form; what is left of a subscription's limits; the cost of sessions that use an API key.

**Done when:** a conversation changes its model with real Claude Code and Codex, and a person sees what their sessions used.

## M10 · Repositories

Sessions that work in people's own repositories: GitHub first, then working with branches and pull requests from the chat, and other git hosts.

**Done when:** a person connects a real GitHub account, a session on each provider clones a private repository and pushes to it, and nothing of the credential is left on the machine.

## M17 · Skills

Reusable instructions that work with every harness, as connectors do.

**Done when:** a person adds a skill once, sessions with Claude Code, Codex and Antigravity use it, and it is gone from the next turn after it was switched off.

## M20 · Plugins

Skills, commands, subagents, hooks and MCP servers that somebody packed together, in every harness.

**Done when:** a person adds a public plugin repository, sees and agrees to what it runs, uses its commands, skills, hooks and servers in sessions with Claude Code, Codex and Antigravity, and all of it is gone from the next turn after it was switched off.

## Not planned

Private networks for machines of Daytona and Railway, until it is known what their sandboxes allow; see [../progress/blockers.md](../progress/blockers.md). Machines of AWS EC2 have them (M18-04).
