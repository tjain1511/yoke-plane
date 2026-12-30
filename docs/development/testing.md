# Testing

Tests run in containers, the same way locally and in automation. Nothing requires a cloud account unless it says "live".

## Levels

| Level | What it proves | Where | Runs |
| --- | --- | --- | --- |
| **Unit** | Pure rules: state transitions, clock arithmetic, permissions, settings resolution, restore budgeting, schema round-trips | `packages/*/src/**/*.test.ts` | every change |
| **Integration** | Repositories and row-level security, job queue claims and leases, API routes against a real PostgreSQL, runtime protocol over a real socket | `packages/db`, `apps/*/test` | every change |
| **Component** | UI components: rendering, keyboard paths, focus, states, both themes | `packages/ui`, `apps/web` (Vitest + Testing Library) | every change |
| **End to end** | The walk-through over HTTP and SSE against the real services, with the fake harness and local provider | `e2e/` (Vitest, `e2e/run.sh`) | before merging a milestone and nightly |
| **Browser** | Every page state in demo mode (accessibility, overflow, console errors) | `visual-app` Compose service | before merging a milestone |
| **Browser, real stack** | What a member, an admin and a viewer do and see, from the sign-in form to the archived session, with a reload in between; a session started by typing and pressing Enter, and one with another harness, model and mode; a session pinned, found and followed from the sidebar; a connector from its setup to a refused call; a sign-in with OAuth on the page of a test server, cancelled, finished and ended; a secret from its form to the turn that has it; a model, an effort and a permission mode chosen in the composer; a setting changed, read by a member and rolled back; a model that gets a price, the cost of the turns before and after, and the limits of a plan, from turns and asked for, until one is reached; images attached, removed, sent and looked at; two subagents and a background command watched, one stopped, and the same after a reload; a message with a code block written with the keys of the box, sent and copied, and the tokens of its turn; a git account, a repository and a branch for a new session, a change of the agent committed, pushed and opened as a pull request, and the move of that session to another provider; an invitation; tokens and a webhook whose secrets are seen once; a terminal | `e2e/gallery/walk-through.mjs` (`e2e/run.sh --browser`) | before merging a milestone |
| **Live** | Our code against a real provider or a real harness CLI, under an explicit budget | `*.live.test.ts` | on demand only |
| **Live, whole product** | Sessions with real Claude Code and Codex on the local provider, through API, connector gateway and web app | `e2e/src/harness/`, `e2e/gallery/harness.mjs` (`e2e/run.sh --live-harness`) | on demand only |

## Rules

- A test names the requirement or task it covers when that is not obvious.
- Time is controlled: domain and controller tests use a fake clock; end-to-end tests use short real timers through settings (idle 2 minutes becomes seconds).
- Each integration test gets its own database or schema and cleans up after itself; tests can run in parallel.
- **Tenancy test:** for every tenant table, rows of organization A are invisible under organization B's context, and inserts with the wrong organization fail. Adding a tenant table without extending this test fails the build.
- **Secret test:** a turn runs with synthetic secret values, then logs, events, API responses and the machine's working directory are searched for them. Zero matches required.
- **Idempotency test:** every route that takes an idempotency key is called twice concurrently and must produce one effect.
- **Cleanup test:** after any test that creates machines, the compute adapter's inventory for that test is empty.
- Flaky tests are fixed or deleted, not retried.
- Test output uses a fixed, non-interactive reporter; some Compose providers attach a terminal.

## End-to-end tests

- `e2e/src/scenarios/` holds the scenarios. Each creates its own sessions and ends them, and the files run in parallel. `e2e/src/governance/` runs alone after them, because it changes settings and members of the organization; it undoes what it changed. `e2e/src/afterwards/` checks what must hold when all are done: no open session, no live machine, nothing left on the worker.
- Actions go through the web address only, after signing in through the identity provider's form. Tests may read the database, over a connection that is read-only.
- Limits are computed in `e2e/src/support/settings.ts` from the timers in `deploy/compose/e2e.yaml`. Do not write a duration into a test when it depends on a timer.
- `receiver` stands for a system that subscribed to events (`e2e/src/fixtures/receiver.ts`). It keeps what it was sent. `e2e/src/support/programs.ts` signs and checks signatures by the documented rules instead of the product's own code.
- `marker-http` is an MCP server the product was not made for (`packages/testing/fixtures/marker-mcp.mjs`). It knows two accounts, one for each member, and its tool `whoami_marker` answers with the account that called.
- `git-host` is a git host with an App, one person and a private repository (`e2e/src/fixtures/git-host.ts`). The browser walk-through signs in there too. All its codes, tokens and secrets contain the text that the logs and the database are searched for.
- `web-nginx` is the web server of the production image with its real configuration (`deploy/containers/web.conf.template`), without the app. `web-address.e2e.ts` checks that it and the development server forward `/hooks/` and `/mcp/` to the api.
- To see which machines really exist, the worker answers `GET /debug/machines` on its health port. It is off when `NODE_ENV` is `production`.

- The browser walk-through checks what only a page can show. Rules of the API belong into a scenario, which is faster and says more when it fails.

## The chat after a reload

Live events and the timeline of a snapshot go through the same code in `apps/web/src/features/chat/timeline.ts`. `timeline.test.ts` holds one recorded session with every event type and opens it after each event: the state must equal the live one, and still be equal at the end. A new event type must be added to that recording; a test fails otherwise.

## How smooth a terminal is

`apps/api/src/access/terminal.bench.ts` measures the real relay, runtime and shell with a delay between browser, api and machine (`packages/testing/src/slow-network.ts`): the echo of a key, the throughput, how long Ctrl+C takes in a flood of output, and how much waits in the tab. It is not part of the gate. In a container with the sources, a database and `TEST_DATABASE_URL`, not as root:

```sh
cd apps/api && tsx src/access/terminal.bench.ts          # round trips of 0, 50, 150 and 300 ms
cd apps/api && tsx src/access/terminal.bench.ts 80 200   # others
```

The numbers of 2026-12-30 are in [ADR 0030](../architecture/decisions/0030-typing-into-a-terminal-far-away.md). What a person sees is measured by `e2e/run.sh --browser`: it types into a terminal 800 ms away, and fails when the keys are not on the screen long before their echo, when a password shows, or when a broken connection loses or repeats a line.

## The check gate

One command runs lint, typecheck, unit and integration tests and the build in a container and exits non-zero on any failure. It must pass before a branch merges into `develop`. The exact command is in [setup.md](setup.md).

## What "verified" means in the tracker

A task is marked done only when its tests ran and passed in a container in that change. If something could not be verified (for example a live provider behaviour during offline work), the task stays open or the gap is written into `docs/progress/current-state.md` under known limitations.

## Live tests

- Require `.env.live` with `YOKE_LIVE_BUDGET_USD` and the provider's credentials; refuse to start otherwise.
- Tag every resource with the run ID, set a provider-side backstop timer, sweep at the end, and verify the provider's inventory is empty.
- On macOS, sync the Podman machine clock first (`scripts/sync-clock.sh`); AWS rejects requests signed with a skewed clock.
- Record cost and anything left behind in `docs/progress/current-state.md`.

Live tests are the `*.live.test.ts` files. The gate does not run them. To run them, put the values into `.env.live` (see [.env.live.example](../../.env.live.example)), then name a provider, or none for all of them:

```sh
scripts/live.sh daytona
scripts/live.sh ec2
scripts/live.sh railway
```

The script syncs the clock of the Podman machine first. For EC2 it asks the AWS CLI on this computer for the credentials of `AWS_PROFILE` and passes them to the container as environment variables; `~/.aws` is not mounted. `YOKE_LIVE_ENV_FILE` names another file than `.env.live`.

| File | Creates | Estimated cost |
| --- | --- | --- |
| `packages/compute-adapters/src/daytona/daytona.live.test.ts` | two Daytona sandboxes, one after the other, for a few minutes | below USD 0.02 |
| `packages/compute-adapters/src/ec2/ec2.live.test.ts` | two `t3.small` instances, one after the other | below USD 0.03 |
| `packages/compute-adapters/src/railway/railway.live.test.ts` | three Railway sandboxes, one after the other; one waits about ten minutes for Railway's idle timer | below USD 0.05 |

`e2e/run.sh --live-harness [directory]` is separate: it starts its own project with `deploy/compose/harness-local.yaml` and runs real Claude Code, and Codex if you signed in with the `harness-login` service (`deploy/compose/harness-live.yaml`), through API, worker, connector gateway and web app. It uses the plans of those logins, for about 28 short turns, and puts pictures of the web app into the directory:

```sh
YOKE_LIVE_ENV_FILE=.env.live e2e/run.sh --live-harness docs/development/screenshots
```

The file needs `YOKE_LIVE_BUDGET_USD` and `CLAUDE_CODE_OAUTH_TOKEN`. Nothing is opened to the internet. At the end the logs and the database are searched for every login that was used. The token of the gateway is searched for there too, and in the files that a CLI leaves on the machine.

`YOKE_LIVE_ONLY=gateway` runs only the test files with that name, without the browser. `YOKE_LIVE_APPROVAL_WAITS=5,330` leaves a question of the gateway open for that many seconds, one turn each, to see whether a CLI gives up. Do both after changing the version of a CLI.

`e2e/hosted-live.sh <provider> [harness]` runs one session of a real harness at a real provider through an installation on the internet, see [hosted.md](hosted.md#check-it-with-a-real-provider).

`e2e/hosted.sh [directory]` checks the production images as they are deployed, offline, see [hosted.md](hosted.md#check-it-without-a-cloud). Run it after changing `deploy/hosted/`, `deploy/compose/hosted.yaml` or `Containerfile.prod`.

Nothing in the `*.live.test.ts` files needs a way from the provider back to this computer: where a test needs a control plane, it runs a stub of it inside the sandbox.
