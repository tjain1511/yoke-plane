# Testing

Tests run in containers, the same way locally and in automation. Nothing requires a cloud account unless it says "live".

## Levels

| Level | What it proves | Where | Runs |
| --- | --- | --- | --- |
| **Unit** | Pure rules: state transitions, clock arithmetic, permissions, settings resolution, restore budgeting, schema round-trips; [property tests](#property-tests) among them. Some start real shells, git or local servers | `*.test.ts`, beside the code | affected, or the full set |
| **Component** | UI components and pages: rendering, keyboard paths, focus, states, both themes | `*.test.tsx` in `packages/ui` and `apps/web` (Vitest, Testing Library, jsdom) | affected, or the full set |
| **Integration** | Repositories and row-level security, job queue claims and leases, API routes against a real PostgreSQL, runtime protocol over a real socket, sign-in through Dex, a real Vault, a real WireGuard server | `*.integration.test.ts`, beside the code | affected, or the full set |
| **Rollout gates** | Tenant isolation, secrets, revocation, budgets, cleanup ([rollout-gates.md](rollout-gates.md)) | `*.gate.integration.test.ts` | with the integration tests |
| **Upgrade** | The migrations of a change on a database that has those of the base branch, and rows: the same schema as from scratch, and no row lost | `packages/db/src/upgrade.integration.test.ts` | with the integration tests |
| **Real CLIs** | Our adapters with the unmodified Claude Code, Codex and Antigravity, and a stand-in for the model. No account, no money and no network | `*.live.test.ts` of `packages/harness-adapters` and `apps/sign-in`, but for `harnesses.live.test.ts` (`vitest.clis.config.ts`, the `clis` service) | when adapters, the runtime or the sign-in service change, or the full set |
| **End to end** | Scenarios over HTTP and SSE against the real services, with the fake harness and local provider | `e2e/src/{scenarios,governance,afterwards}` (Vitest, `e2e/run.sh`) | affected, or the full set |
| **Browser, real stack** | What a member, an admin and a viewer do and see, from the sign-in form to the archived session. [The feature map](feature-map.md) says which step shows what | `e2e/gallery/walk-through.mjs` (`e2e/run.sh --browser`) | affected, or the full set |
| **Browser, demo pages** | Every page state with invented data, in both themes and several sizes: accessibility, overflow, size for fingers, console errors. Pictures are taken, and nothing compares them | `e2e/gallery/app.mjs`, the `visual-app` service | affected, or the full set |
| **Browser, components** | The gallery of components: accessibility with real layout and colours | `e2e/gallery/gallery.mjs`, the `visual` service | affected, or the full set |
| **Hosted stack** | The production images behind their proxy, a restart, and a search of the logs for secrets | `e2e/hosted.sh`, `deploy/hosted/*.test.sh` | affected, or the full set |
| **The checks themselves** | The plan, the map, the guards below | `scripts/ci/*.test.mjs` (`pnpm test:plan`) | every push |
| **Live** | Our code against a real provider, a real model or a real installation, under an explicit budget | see [below](#what-never-runs-in-ci) | by hand only |

### What never runs in CI

The repository is public and its CI has no secrets, so whatever needs an account, a login or money is started by a person. `scripts/ci/test-files.test.mjs` has the list, and a test file that is neither there nor in a job of CI fails the plan.

| What | Needs | How | When |
| --- | --- | --- | --- |
| Compute providers: `packages/compute-adapters/src/{daytona,ec2,railway}/*.live.test.ts` | `.env.live`, a few cents | `scripts/live.sh <provider>` | a change to that adapter, and before a release |
| Harnesses with real models: `harnesses.live.test.ts` | the logins, a few short turns | the `harness-live` service ([README](../../packages/harness-adapters/README.md#tests)) | another version of a CLI, and before a release |
| Real harnesses through the whole product: `e2e/src/harness/`, `e2e/gallery/harness.mjs` | the logins, about 28 turns | `e2e/run.sh --live-harness` | the same |
| An installation with a real provider: `e2e/src/hosted/`, `e2e/gallery/hosted-*.mjs` | an installation, a provider | `e2e/hosted-live.sh <provider> [harness]` ([hosted.md](hosted.md#check-it-with-a-real-provider)) | after a deployment that touches machines. Never while a deployment runs |
| The desktop with real browsers | 400 MB of downloads | `e2e/desktop-browser.sh` | a change to the browser of a session |
| The delay of a terminal | a database | `apps/api/src/access/terminal.bench.ts`, [below](#how-smooth-a-terminal-is) | a measurement, not a test |

**Before a release** run the first four, one provider at a time, and write into `docs/progress/current-state.md` what ran, on which combination, and what was not tried. A result for one provider and harness says nothing about another.

## Rules

- A test names the requirement or task it covers when that is not obvious.
- Time is controlled: domain and controller tests use a fake clock; end-to-end tests use short real timers through settings (idle 2 minutes becomes seconds).
- Each integration test gets its own database or schema and cleans up after itself; tests can run in parallel.
- **Tenancy test:** for every tenant table, rows of organization A are invisible under organization B's context, and inserts with the wrong organization fail. Adding a tenant table without extending this test fails the build.
- **Secret test:** a turn runs with synthetic secret values, then logs, events, API responses and the machine's working directory are searched for them. Zero matches required.
- **Idempotency test:** every route that takes an idempotency key is called twice concurrently and must produce one effect.
- **Cleanup test:** after any test that creates machines, the compute adapter's inventory for that test is empty.
- **Never skip, sleep or retry a flaky test.** Find the cause, which has been a fault of the product several times, or delete the test and record why. `retry:` and `.only` fail the plan.
- **A test that skips itself fails in CI.** The containers have every service and program that tests ask for, and set `YOKE_NO_SKIPS`, so a skip there means that Dex, Vault or the VPN did not start. `scripts/ci/no-skips.mjs` is the reporter that fails the run. Its list of exceptions is empty.
- A test waits for what it needs, never for a time. When the code under test measures time, the test controls that clock (`vi.useFakeTimers({ toFake: ['performance'] })`).
- A fixed wait is right only where a test shows that **nothing** happens, or where the time itself is the subject, such as frames or the rhythm of keys. A busy computer cannot make such a test fail. Before it, the test waits for the state from which nothing may happen. In the browser scripts `settled(page)` (`e2e/gallery/settled.mjs`) waits until a page has come to rest.
- A test server listens on port 0 and says where it is. Never look for a free port to use it later: another process can get it in between. What has to know an address in advance starts after the server, as the api does after the gateway in `startTestGateway`, or gets the address of a forwarder. Where the product ignores ports that the system gives out, a file has fixed numbers that no other file uses.
- A credential that has to end is ended by the test (`vault.revoke`). One that lives for a second can end before its first use.
- `resetSessions` may run while an api or a worker still finishes the work of the test before. It takes all its locks at once or none, so nobody waits for the other. Do not `truncate` in a test.
- A component test file that opens pages imports them at its top. Pages load their code on demand, and on a busy machine that alone takes longer than a test may wait.
- Test servers close through `teardownStep` (`packages/testing/src/teardown.ts`). A close that takes longer than 10 seconds prints the sockets and timers that are still open.
- Test output uses a fixed, non-interactive reporter; some Compose providers attach a terminal.

## Property tests

`*.property.test.ts` are unit tests that say what is true of any input, and let `fast-check` look for one of which it is not. Write one where the rule is easier to say than the cases: a round trip, an order that does not matter, a state that is never left, something that never leads out of its folder. An example stays better where the exact result matters.

- Import `fc`, `runs` and `arbitraryOf` from `@yoke/contracts/testing`. `arbitraryOf(schema)` makes input that a contract accepts. A new contract is covered by `contracts.property.test.ts` by itself.
- The seed is fixed, so that a commit always gets the same verdict. A failure prints the seed, the path to the case and the smallest input that fails.
- To look for more, run a file with `YOKE_PROPERTY_SEED=random YOKE_PROPERTY_RUNS=5000`, and with the printed number as the seed to see a case again.
- What it finds becomes an example with a name next to the fix. Keep a file below a second or two: `runs(0.25)` does a quarter of the cases, `runs(5)` five times as many.

## Reliability checklist

Read the diff for the trigger, then do the check. Every row comes from something that went wrong here.

| The diff has | Check | What happened |
| --- | --- | --- |
| A file in `packages/db/migrations/` | Its number is higher than every one on `develop` *now*. CI checks that, and the upgrade with rows | A branch added a lower number than one that was merged meanwhile. CI starts from an empty database and was green, and an installation refused to start |
| A change to a migration that is on `develop` | Undo it, and write a new one | The migrator compares checksums and stops |
| An answer sent, or an event published, in a transaction | It goes out after the commit | A file that its owner had deleted was still there for the next request |
| A connection or a grant that is opened | It is written down before the first byte passes | A connection was in use while a revocation did not know it |
| A scenario that changes an account, a connection or a setting | A person of its own, or the folder `governance/`, whose files run alone | Scenarios ran side by side as the same member, and the token of one was on the machine of the other |
| A port number, or a helper that finds a free one | The server takes port 0 and says which it got | A port was opened, closed and given away, and another process took it |
| `sleep`, `setTimeout` or a number of milliseconds in a test | Wait for the thing itself: a line in a file, an event, a row. A clock that the code measures is a fake one | A file was read before the program that writes it had run; an audit entry was looked for right after the effect |
| `truncate` or a reset between tests | Nothing of the test before still works on the database | Truncating met a request that was still finishing, and PostgreSQL ended one of them as a deadlock |
| A value or secret that a machine has outside of a turn | What takes it away again: the end of the turn, a pause, a revocation, the end of the connection | The token of a person's account reached all machines of that person, also those of a scenario that expected none |
| A new type of event | An entry in `events.integration.test.ts` and in the recording of `timeline.test.ts` | Eight branches forgot it. The tests said so each time, after a whole run |
| A setting that is changed and used at once | Wait until the service that decides has read it | A test typed right after a setting was off, and could meet a relay with the old answer |
| A deployment | No hosted check is running, and none starts before it is over | A deployment restarted the services under a check, whose failures said nothing about the product |

## End-to-end tests

- `e2e/src/scenarios/` holds the scenarios. Each creates its own sessions and ends them, and the files run in parallel. `e2e/src/governance/` runs alone after them, because it changes settings and members of the organization; it undoes what it changed. `e2e/src/afterwards/` checks what must hold when all are done: no open session, no live machine, nothing left on the worker.
- `member` and `member2` are shared by files that run at the same time. A file that changes what **all** sessions of a person have, such as a git account or a skill that is on by default, uses a person of its own: `join` in `e2e/src/support/people.ts`, with a name in `deploy/dex/config.yaml`. What belongs to the organization, such as the audit log, is read whole (`auditLog`), not only its newest page.
- A scenario is for what only the real stack shows. A rule of the api that its integration tests prove needs none.
- Actions go through the web address only, after signing in through the identity provider's form. Tests may read the database, over a connection that is read-only.
- Limits are computed in `e2e/src/support/settings.ts` from the timers in `deploy/compose/e2e.yaml`. Do not write a duration into a test when it depends on a timer.
- `receiver` stands for a system that subscribed to events (`e2e/src/fixtures/receiver.ts`). It keeps what it was sent. `e2e/src/support/programs.ts` signs and checks signatures by the documented rules instead of the product's own code.
- `marker-http` is an MCP server the product was not made for (`packages/testing/fixtures/marker-mcp.mjs`). It knows two accounts, one for each member, and its tool `whoami_marker` answers with the account that called.
- `git-host` is a git host with an App, private repositories and two people, one for each scenario file that connects an account (`e2e/src/fixtures/git-host.ts`). The browser walk-through signs in there too. All its codes, tokens and secrets contain the text that the logs and the database are searched for.
- `web-nginx` is the web server of the production image with its real configuration (`deploy/containers/web.conf.template`), without the app. `web-address.e2e.ts` checks that it and the development server forward `/hooks/` and `/mcp/` to the api.
- To see which machines really exist, the worker answers `GET /debug/machines` on its health port. It is off when `NODE_ENV` is `production`.
- A scenario that does something to all sessions of a person, or counts them, has somebody of its own: `join` in `e2e/src/support/people.ts` invites one of those in `deploy/dex/config.yaml`. Two files that share a person can disturb each other, because files run in parallel.
- The browser walk-through checks what only a page can show. In `recent-features.mjs`, four people do their steps at the same time after the step `chat`; when one of them breaks, the others go on, the report names the step, and the picture is `failed-<person>.png`. Rules of the API belong into a scenario, which is faster and says more when it fails.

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

One command runs lint, typecheck, unit and integration tests and the build in a container and exits non-zero on any failure. The exact command is in [setup.md](setup.md). It is part of the full set below; a targeted change needs only the checks that it affects.

## Frames on a slow phone

The first part of the demo pages also measures how the app moves on a phone whose processor is four times slower (`e2e/gallery/frames.mjs`): the list of sessions while it scrolls, a chat while an answer is written, the drawer, and a dialog as a sheet, which a finger also pulls down. Its log has one line `frames:` for each, and the compressed size of what the first page of a session loads. It fails when the sheet does not follow the finger, go back or close, and otherwise only when half of the frames take longer than two of a screen with 60 per second, because the machines of CI differ. Compare the numbers with those of the branch before.

## Checks in GitHub Actions

`.github/workflows/ci.yml` runs on every push to any branch, on pull requests into `develop`, and by hand (Actions, CI, "Run workflow"). `scripts/ci/plan.mjs` chooses one of two tiers. The summary of the run says which one, and why. A branch is compared with where it left `develop`, so every push checks all of the branch; a new push ends the run of the one before. A push to `develop` is compared with what was there before it, and always runs to the end.

| Tier | When | What runs |
| --- | --- | --- |
| **Affected** | A targeted change | Format and lint of the changed files; types and builds of their workspaces and of those that use them; the unit, component and integration tests that import what changed (`vitest related`); scenarios, pages and the hosted stack only where `scripts/ci/map.json` says so. Documents alone run nothing but a check for conflict markers and stray white space. |
| **Full** | Contracts, `domain`, migrations, dependencies, tooling or containers changed; what decides about a change did (below); more than 40 files or 3 workspaces; several feature branches merged in one push; or somebody asks for it | Everything: the gate, the real CLIs, all scenarios, both browser passes, the gallery and the hosted stack |

Before all of them, for every push, the Plan job runs what takes seconds and needs no package:

| Guard | Fails when | What to do |
| --- | --- | --- |
| `scripts/ci/migrations.mjs` | A new migration does not come after the newest one of `develop`, or one that `develop` has was changed, renamed or deleted | The message has the `git mv` to run |
| `scripts/ci/test-files.test.mjs` | A test file is in no job, or in two; a config of Vitest is unknown; a test has `.only` or `retry` | Name the file as the configs expect, or add it to the list of those that need an account |
| `scripts/ci/plan.test.mjs` | A scenario, a feature of the web app or a workspace is not reached by the map, or the map names something that is gone | Add the paths that it proves to `scripts/ci/map.json` |

**A change does not judge itself.** `.github/`, `scripts/ci/`, every `vitest*.config.ts` and the two scripts `e2e/run.sh` and `e2e/hosted.sh` get the full set, whatever was asked for. Because the rule is in a file of the branch, `scripts/ci/judge.sh` also asks the copy of `scripts/ci` on `develop` about the same files, and the larger tier wins. The limit: GitHub runs the workflow of the branch, so a change to the workflow itself can still leave out a job. That shows in the diff, and has to be read there.

**The policy (owner, 2026-12-30).** A targeted change may be merged and deployed after the affected tier. A deploy alone is no reason for the full set. That is for a major feature, or a change to several areas at once. The accepted risk: a targeted change that breaks a part it does not reach by an import or by the map is found after the deploy, not before.

- **Heavy tests run in CI only (owner, 2026-12-30).** On your computer run the format check, lint, type check and the test files that you wrote or changed. Do not run the gate, scenarios, browser passes or the hosted check there; push the branch instead.
- **To force the full set:** write `[full-checks]` into the message of the last commit that you push, choose `full` when starting it by hand, or put the label `full-checks` on the pull request.
- **Say which tier ran** when you report a change, and what was not run. An affected run does not verify the whole product.
- **On your computer:** `scripts/check-affected.sh [base]` runs the affected static checks, tests and builds in containers, for work without a connection. For one check: `scripts/ci/run.sh <check> [arguments]`.
- **The map:** an import shows which unit and integration tests a change reaches. What imports do not show is in `scripts/ci/map.json`: which pages, steps of the walk-through and scenarios belong to a path. A path of the web app, a service or `e2e/` without an entry runs all of its kind. Add an entry with a new feature; A change to the adapters, the runtime or the sign-in service runs the real CLIs. `pnpm test:plan` fails when a feature of the web app or a scenario has no entry, when something that the fake harness or the local provider imports reaches no scenario, or when an entry names something that is gone.
- **Slow tests:** the summary of each check lists its five slowest tests that took a second or more, as `slow:`. Look there when a test starts to fail now and then.
- **Results:** see below. Every job keeps its logs and pictures for 7 days as an artefact.
- **No secrets.** These checks are the offline path and must stay so. Actions of others are pinned to a commit.

### Read the results without signing in

The repository is public, so its API answers without a login, 60 times an hour for each address. Put the owner and the name of the repository into `REPO`.

```sh
REPO=<owner>/<repository>
API=https://api.github.com/repos/$REPO
# The runs of a branch, newest first: id, commit, status, conclusion
curl -s "$API/actions/runs?branch=feat/example&per_page=5" |
  jq -r '.workflow_runs[] | [.id, .head_sha[:8], .status, .conclusion] | @tsv'
# The jobs of a run: id, name, conclusion
curl -s "$API/actions/runs/<run id>/jobs?per_page=50" | jq -r '.jobs[] | [.id, .name, .status, .conclusion] | @tsv'
# What a job says: tests, failures, the end of the log of a failed check, peak memory
curl -s "$API/check-runs/<job id>/annotations" | jq -r '.[] | .title, .message'
```

Compare the commit with yours before you believe a result. Whole logs and artefacts need any GitHub login: `gh run view <run id> -R $REPO --log-failed` and `gh run download <run id> -R $REPO`. Everybody can read the logs, so nothing private may be printed.

### What only the full set finds

- A page that a change to a shared component makes too wide or unreadable, when the page is not in the component's map entry.
- A migration that an installation with other data refuses, and `e2e/src/afterwards/`, which looks at what all scenarios left.
- A scenario that depends on the timing or the order of a service that the map does not connect to it.
- Things that are only true of all parts together: a secret in the log of a service that the change did not touch, or a machine left over by another scenario.
- A test that was already wrong on `develop` and has nothing to do with the change.

### Machines and limits

- A public repository pays nothing for the standard runners. GitHub lists 4 processors, 16 GB of memory and 14 GB of disk for them. Every job says what it had and the most memory that was in use. An account on the free plan has 20 jobs at a time, for all branches together; more of them wait.
- Memory is not short; processors are. Vitest, the scenarios and the demo pass start as many workers as the runner has processors for.
- **The full set takes about 8 minutes**, which is the median of 40 green runs on 2027-01-02, and the longest took 12. The demo pages, the unit tests and the real CLIs are the longest jobs. The plan makes at most 13 jobs of it, so that other branches find runners too: `runners` in `scripts/ci/plan.mjs` divides the demo pages, the integration tests and the walk-through. A selection stays in one piece. A change to one component takes about 4 minutes, documents half a minute.
- **"All checks"** is the last job and has one result for all of them. The others go on when one fails.
- **The programs of the vendors** are pinned in `deploy/containers/Containerfile.harness-live`: Claude Code and Codex by their exact npm version, Antigravity by its release and a SHA-512 checksum. CI keeps the image with them in its cache, by the content of that file, so a run does not depend on the vendors' servers. GitHub deletes a cache that nobody used for 7 days, and only one that was made on `develop` is there for every branch. The tests run without a network.
- **Every job builds its own images**, in 45 to 60 s. To build them once and share them would be slower: all jobs would wait for that build, its upload and their download. Of a build, a cache would save only the download of the packages, 6 to 13 s.
- Nothing is installed with `apt-get` in the image of the browser checks: the package mirror needed 200 s once.
- The demo pass uses a built app (`deploy/compose/demo-built.yaml`), which opens pages faster than the development server.
- Only amd64 is tested. What needs an account never runs here.
- Not tried yet: a pull request, the label, and starting it by hand. Tried on 2026-12-30: the marker, a branch that needs the affected checks only, and a push that ends the run before it.

## What "verified" means in the tracker

A task is marked done only when its tests ran and passed in a container in that change. If something could not be verified (for example a live provider behaviour during offline work, or checks that the affected tier left out), the task stays open or the gap is written into `docs/progress/current-state.md` under known limitations.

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

`e2e/run.sh --live-harness [directory]` is separate: it starts its own project with `deploy/compose/harness-local.yaml` and runs real Claude Code, and Codex if you signed in with the `harness-login` service (`deploy/compose/harness-live.yaml`), through API, worker, connector gateway and web app. It uses the plans of those logins, for about 28 short turns, and puts pictures of the web app into the directory, which git ignores:

```sh
YOKE_LIVE_ENV_FILE=.env.live e2e/run.sh --live-harness docs/development/screenshots
```

The file needs `YOKE_LIVE_BUDGET_USD` and `CLAUDE_CODE_OAUTH_TOKEN`. Nothing is opened to the internet. At the end the logs and the database are searched for every login that was used. The token of the gateway is searched for there too, and in the files that a CLI leaves on the machine.

`YOKE_LIVE_ONLY=gateway` runs only the test files with that name, without the browser. `YOKE_LIVE_APPROVAL_WAITS=5,330` leaves a question of the gateway open for that many seconds, one turn each, to see whether a CLI gives up. Do both after changing the version of a CLI.

`e2e/hosted-live.sh <provider> [harness]` runs one session of a real harness at a real provider through an installation on the internet, see [hosted.md](hosted.md#check-it-with-a-real-provider).

`e2e/hosted.sh [directory]` checks the production images as they are deployed, offline, see [hosted.md](hosted.md#check-it-without-a-cloud). Run it after changing `deploy/hosted/`, `deploy/compose/hosted.yaml` or `Containerfile.prod`.

Nothing in the `*.live.test.ts` files needs a way from the provider back to this computer: where a test needs a control plane, it runs a stub of it inside the sandbox.
