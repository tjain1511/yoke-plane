# Yoke Plane engineering contract

Entry point for any coding agent. You should be able to resume work from this file and the documents it links, with no conversation history.

## Start here

1. `docs/progress/current-state.md` — what exists, which branch, what is verified.
2. `docs/architecture/overview.md` — the system in ten minutes; then the document for the area you will touch.
3. `docs/progress/tasks.md` — take the first `todo` whose dependencies are `done`.
4. `docs/progress/blockers.md` — decisions taken by default; do not reopen them, build on them.

## Repository map

```
apps/        api · worker · gateway · sign-in · runtime · web          deployable processes
packages/    contracts · domain · db · config · secrets · oauth · git-hosts · harness-adapters · compute-adapters · ui · testing
deploy/      container files, Compose pieces, identity-provider config
docs/        architecture (with decisions/) · product · development · progress
e2e/         end-to-end scenarios, browser checks and their fixtures
scripts/     live tests, bundling, brand assets
```

## Architectural constraints (do not break without a new decision record)

- **Contracts first.** Every payload, event and runtime frame is a zod schema in `packages/contracts`. Change the schema and both sides in one commit.
- **Import direction.** `domain` imports only `contracts`. Packages never import apps. `web` imports only `contracts` and `ui`.
- **Tenancy twice.** Every tenant table has `organization_id` and a row-level security policy; every repository call takes a tenant context.
- **Database first.** Write intent before any external call. Every job is idempotent and keyed.
- **The controller owns both clocks.** Never rely on a provider's idle or lifetime timer.
- **Adapters stay thin.** Harness-specific behaviour only in `packages/harness-adapters`; provider-specific only in `packages/compute-adapters`. No per-connector code.
- **Secrets are references.** Resolve per turn, inject into a minimal environment, never at machine creation, never log.
- **Offline path stays green.** The fake harness, local provider and local identity provider must run the whole product with no cloud account.
- State transitions go through `packages/domain` functions. No service sets a status column directly.

## Working method

- **Branches:** integrate on `develop`. Work on `feat/…`, `fix/…`, `refactor/…`, `docs/…`; merge with `--no-ff` after the checks that the change needs pass. Never commit to `master`; never push unless asked.
- **Models:** Fable 5.2 for architecture, contracts, decisions and review. Opus 5.6 for implementation, tests, debugging and documentation. Independent tasks run as parallel agents in separate git worktrees against written contracts; one coordinator reviews and integrates.
- **Parallel agents and containers:** use a unique Compose project name (`-p yoke-<task>`) and do not publish host ports in tests, so agents do not collide.
- **Checks:** a targeted change needs only the affected tier, and may be deployed after it (GitHub Actions runs it on every push of a branch; `[full-checks]` in the last commit message forces the full set). The full set is for a major feature or a change to several areas; `scripts/ci/plan.mjs` decides and says why. Report which tier ran. Heavy tests run in CI only: on this computer run format, lint, types and your own test files, then push the branch and read its run (no login needed). See "Checks in GitHub Actions" in `docs/development/testing.md`.
- **Definition of done:** acceptance criteria met; the checks of the change's tier pass in a container; containerized run verified where it applies; docs and `docs/progress/tasks.md` updated; committed atomically. Never mark unverified work as done; say what was not verified.
- **Decisions:** anything expensive to reverse gets a record in `docs/architecture/decisions/`. A product question the documents leave open goes to `docs/progress/blockers.md` with the default you built on.
- **At each checkpoint** update `docs/progress/current-state.md`: what changed, what is verified, limitations, next tasks.

Commands are in `docs/development/setup.md`.

Read README.md and docs/ before implementation. The initial scope is three harnesses (Claude Code, Codex, Antigravity) and three providers (Daytona, AWS EC2, Railway). Never assume a successful test on one combination validates another.

## Container-first development

- Package every first-party service, test runner, migration and local dependency in an OCI image. Use Containerfiles and Podman Compose. Keep a single documented command for bringing up the complete local stack as services land.
- Support macOS Podman Machine and rootless Linux. Test arm64 and amd64. Use non-root users, explicit ports on localhost, health checks, persistent named volumes where required and reproducible image versions. Do not depend on a host Docker socket, privileged mode or host language runtimes.
- Keep a clean offline test path using fake adapters and synthetic identities. Require explicit selection of a live profile and budget before billable tests. Containerizing the platform does not replace VM-per-session isolation. Deploy the session runtime as a container inside each guest where supported. Validate nested Podman separately.
- A clean machine with Podman and Compose must be able to build, launch, test, restart and stop the complete implemented stack without host Node, database or cloud credentials. Preserve intended data on restart and document destructive resets separately.

## Commits

- Commit as you go, without waiting to be asked, once a change is complete and its checks pass. Work on a branch, never directly on `master`. Do not push unless asked.
- Keep every commit atomic: one logical change, with the tests and docs that belong to it, leaving the repository in a working state. Split unrelated changes. Do not mix refactors, formatting or generated output with behavior changes.
- Agent-made commits use the author `Claude <noreply@anthropic.com>` (`git commit --author=…`). Do not change the repository's git identity.
- Write a short imperative subject with a scope prefix (`feat`, `fix`, `test`, `docs`, `build`, `chore`), and say why in the body when it is not obvious.
- Before each commit, check the staged file list. Never commit `.env*` files other than `.env.live.example`, credentials, tokens, login files or raw private logs.

## Chat UI

The product must have a proper, fully functional web chat UI as the main way to use an isolated session. Build it on a popular, good-looking UI library instead of from scratch. The implementing agents scope and detail the features and choose the library.

## Implementation order

1. Prove the common session events, account modes, MCP bridge, remote access and cleanup against real providers using disposable resources. Record failures and decide what to support.
2. Build a vertical slice with browser login and tenant roles, a provider profile, one harness, one VM, streamed conversation, external history, expiry and verified cleanup.
3. Add adapters without changing the dashboard contract. Complete the matrix, connector sharing, API and webhook idempotency, credentials, automation and audit controls.
4. Gate shared rollout on tenant isolation, secret handling, access revocation, budget enforcement and orphan cleanup.

Use typed, versioned settings with platform, organization, project, user and session scopes. Enforce locks in the backend. Configure accounts and boot sources through the dashboard. Keep CLI-specific behavior in harness adapters. No per-connector code for compatible MCP servers. Keep every live account and tenant isolated. Never check in secrets.
