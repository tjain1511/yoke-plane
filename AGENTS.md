# Yoke Plane engineering contract

Entry point for any coding agent. You should be able to resume work from this file and the documents it links, with no conversation history.

## Start here

1. `docs/progress/current-state.md` — what exists, what is verified and where, known limitations.
2. `docs/architecture/overview.md` — the system in ten minutes; then the document for the area you will touch.
3. `docs/progress/tasks.md` — take the first `todo` whose dependencies are `done`.
4. `docs/progress/blockers.md` — decisions taken by default; do not reopen them, build on them.

Commands are in `docs/development/setup.md`, rules for code in `docs/development/conventions.md`.

## Repository map

```
apps/        api · worker · gateway · sign-in · runtime · web          deployable processes
packages/    contracts · domain · db · config · secrets · oauth · git-hosts · harness-adapters · compute-adapters · ui · testing
compose.yaml the development stack, offline
deploy/      containers/ (images) · compose/ (overrides and the hosted stack) · hosted/ (bundle, install) · dex/ (identity provider)
docs/        architecture (with decisions/) · product · development · progress
e2e/         end-to-end scenarios, browser checks and their fixtures
scripts/     ci/ (what CI runs) · live tests, bundling, brand assets
assets/      the logo and its sources
.github/     the CI workflow
```

## Architectural constraints (do not break without a new decision record)

- **Contracts first.** Every payload, event and runtime frame is a zod schema in `packages/contracts`. Change the schema and both sides in one commit.
- **Import direction.** `domain` imports only `contracts`. Packages never import apps. `web` imports only `contracts` and `ui`.
- **Tenancy twice.** Every tenant table has `organization_id` and a row-level security policy; every repository call takes a tenant context.
- **Database first.** Write intent before any external call. Every job is idempotent and keyed.
- **The controller owns both clocks.** Never rely on a provider's idle or lifetime timer.
- **Adapters stay thin.** Harness-specific behaviour only in `packages/harness-adapters`; provider-specific only in `packages/compute-adapters`. No per-connector code.
- **Secrets are references.** Resolve them while the machine runs, for its turns and, unless `secrets.availability` says `turn`, for the whole machine ([0057](docs/architecture/decisions/0057-values-on-the-whole-machine.md)). On the machine only in memory, never at machine creation, gone before it sleeps, never log.
- **Offline path stays green.** The fake harness, local provider and local identity provider must run the whole product with no cloud account.
- State transitions go through `packages/domain` functions. No service sets a status column directly.

## Working method

- **Branches:** integrate on `develop`. Work on `feat/…`, `fix/…`, `refactor/…`, `docs/…`; merge with `--no-ff` after the checks that the change needs pass. `develop` is the default branch. Never commit to `develop` directly, and do not use `master`. Push your own branch to have it checked; `develop` is pushed by whoever integrates. Never rewrite a branch that others use.
- **Models:** Fable 5.2 for architecture, contracts, decisions and review. Opus 5.6 for implementation, tests, debugging and documentation. Independent tasks run as parallel agents in separate git worktrees against written contracts; one coordinator reviews and integrates.
- **Parallel agents and containers:** use a unique Compose project name (`-p yoke-<task>`) and do not publish host ports in tests, so agents do not collide.
- **Checks:** a targeted change needs only the affected tier, and may be deployed after it (GitHub Actions runs it on every push of a branch; `[full-checks]` in the last commit message forces the full set). The full set is for a major feature or a change to several areas; `scripts/ci/plan.mjs` decides and says why. Report which tier ran. Heavy tests run in CI only: on this computer run format, lint, types and your own test files, then push the branch and read its run (no login needed). See "Checks in GitHub Actions" in `docs/development/testing.md`.
- **Definition of done:** acceptance criteria met; the checks of the change's tier pass in a container; containerized run verified where it applies; docs and `docs/progress/tasks.md` updated; committed atomically. Never mark unverified work as done; say what was not verified.
- **Flaky tests:** never skip, sleep or retry a flaky test: find the cause, or delete it and record why. A red run is explained before the next push.
- **Three rounds:** after three failed fix rounds on one problem, stop and hand over to the owner with what you tried and what you know.
- **See it work:** `scripts/verify.sh [step]` drives the offline stack in a browser and keeps pictures ([feature map](docs/development/feature-map.md), and the skill in `.claude/skills/verify/`). Read the [reliability checklist](docs/development/testing.md#reliability-checklist) against your diff.
- **Merges say how they were verified:** the message of a merge into `develop` ends with `Verified: <tier>, run <id>` ([conventions](docs/development/conventions.md#commits)).
- **Decisions:** anything expensive to reverse gets a record in `docs/architecture/decisions/`. A product question the documents leave open goes to `docs/progress/blockers.md` with the default you built on.
- **At each checkpoint** update `docs/progress/current-state.md`: what changed, what is verified, limitations, next tasks.

The initial scope is three harnesses (Claude Code, Codex, Antigravity) and three providers (Daytona, AWS EC2, Railway). Never assume a successful test on one combination validates another.

## Container-first development

- Package every first-party service, test runner, migration and local dependency in an OCI image. Use Containerfiles and Podman Compose. Keep a single documented command for bringing up the complete local stack as services land.
- Support macOS Podman Machine and rootless Linux, on arm64 and amd64. CI tests amd64 only. Use non-root users, explicit ports on localhost, health checks, persistent named volumes where required and reproducible image versions. Do not depend on a host Docker socket, privileged mode or host language runtimes.
- Keep a clean offline test path using fake adapters and synthetic identities. Require explicit selection of a live profile and budget before billable tests. Containerizing the platform does not replace VM-per-session isolation: in a session machine the runtime is a process, and nothing else shares that machine.
- A clean machine with Podman and Compose must be able to build, launch, test, restart and stop the complete implemented stack without host Node, database or cloud credentials. Preserve intended data on restart and document destructive resets separately.

## Commits

- Commit as you go, without waiting to be asked, once a change is complete and its checks pass. Work on a branch.
- Keep every commit atomic: one logical change, with the tests and docs that belong to it, leaving the repository in a working state. Split unrelated changes. Do not mix refactors, formatting or generated output with behavior changes.
- Agent-made commits use the author `Claude <noreply@anthropic.com>` (`git commit --author=…`). Do not change the repository's git identity.
- Write a short imperative subject with a scope prefix (`feat`, `fix`, `test`, `docs`, `build`, `chore`), and say why in the body when it is not obvious.
- The repository is public. Nothing private goes into it: no names of people, addresses (only `…@example.test`), hosts, resource IDs, session IDs or paths of a computer. Refer to a migration by what it does, not by its number.
- Before each commit, check the staged file list. Never commit `.env*` files other than `.env.example` and `.env.live.example`, credentials, tokens, login files or raw private logs.

## Product rules

- The web chat is the main way to use a session. Its components are in `packages/ui`, on Radix, Tailwind and assistant-ui (decisions 0013 and 0014).
- Settings are typed, with platform, organization, project, user and session scopes, and live in `packages/domain/src/settings.ts`. Locks are enforced in the backend.
- Accounts, providers and connectors are configured in the web app. No code for a single connector.
- Every live account and tenant stays isolated. Shared rollout depends on the five gates in `docs/development/rollout-gates.md`: tenant isolation, secret handling, access revocation, budget enforcement, orphan cleanup.
