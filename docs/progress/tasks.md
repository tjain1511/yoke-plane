# Task tracker

Status values: `todo`, `doing`, `review`, `done`, `blocked`. A task is `done` only when its acceptance criteria are met, its checks pass in a container, docs are updated and it is merged to `develop`. Update this file in the same merge.

Format: `ID · status · title — acceptance (depends on)`.

## M0 · Foundations

- M0-01 · done · Workspace scaffold and Compose stack — one command to a healthy stack; check gate passes; data survives restart
- M0-02 · done · Architecture set — overview, components, lifecycle, database, API, security, infrastructure
- M0-03 · done · Decision records 0001–0014
- M0-04 · done · Roadmap, tracker, current state, blockers, AGENTS.md entry point
- M0-05 · done · Conventions and testing guides — branch, commit, review, test levels (M0-01)
- M0-06 · done · Import-direction lint rule between packages (M0-01)

## M1 · Vertical slice, offline

Contracts first, then three tracks in parallel.

- M1-01 · done · `packages/contracts`: API payloads, session events, runtime frames as zod schemas — schemas compile, round-trip tests (M0-01)
- M1-02 · done · `packages/domain`: session, machine and turn state machines; clock arithmetic; permission table; restore builder — pure, 100% of transitions tested (M1-01)

Track A · data and API
- M1-10 · done · Migrations for identity, tenancy, sessions, events, approvals, jobs, audit, with row-level security — isolation test across two organizations for every tenant table (M0-01)
- M1-11 · done · Repositories with tenant context; transaction helper that sets the context (M1-10)
- M1-12 · done · OIDC sign-in against Dex, web sessions, CSRF, `/me`, organization switch — viewer, member, admin behave per the permission table (M1-11)
- M1-13 · done · Projects and sessions API with idempotent create (M1-11, M1-01)
- M1-14 · done · Messages API: one transaction for message, turn and job (M1-13)
- M1-15 · done · SSE event stream with snapshot and `Last-Event-ID` resume (M1-13)
- M1-16 · done · Approvals and interrupt endpoints (M1-15)
- M1-17 · done · Audit log writes and read endpoint (M1-11)
- M1-18 · done · Runtime WebSocket endpoint with bootstrap tokens and event persistence (M1-11, M1-01)

Track B · controller and runtime
- M1-20 · done · Job queue: claim with lease, retry, keyed dedupe (M1-10)
- M1-21 · done · Compute adapter interface and the `local` adapter (M1-02)
- M1-22 · done · `apps/runtime`: connect, run turn, spool and resend, heartbeat (M1-01)
- M1-23 · done · Harness adapter interface and the fake harness with scripted behaviours (M1-02)
- M1-24 · done · Controller: ensure machine, dispatch turn, replace machine with restore context (M1-20, M1-21, M1-18)
- M1-25 · done · Clock loop for idle pause and lifetime expiry, tested with a fake clock and short real timers (M1-24)
- M1-26 · done · Reconciler: adopt, repair, destroy; pending teardown retry (M1-24)

Track C · interface
- M1-30 · done · Tailwind v4 with theme tokens as CSS variables; light/dark/system with persistence (M0-01)
- M1-31 · done · Core components on Radix primitives in `packages/ui`: button, input, select, dialog, menu, tabs, toast, table, badge, skeleton, empty and error states — keyboard and focus tested (M1-30)
- M1-32 · done · App shell: sign-in, organization switcher, navigation, responsive layout (M1-31, M1-12)
- M1-33 · done · Session list and create-session flow showing effective settings and expiry (M1-32, M1-13)
- M1-34 · done · Chat view on assistant-ui primitives driven by the event stream: streaming, tool calls, approvals, interrupt, machine status, expiry warning (M1-33, M1-15)
- M1-35 · done · Audit page (M1-32, M1-17)
- M1-36 · done · Component gallery page for visual checks (M1-31)

Integration
- M1-40 · done · End-to-end walk-through test in containers: over HTTP and SSE with `e2e/run.sh`, in a browser with `e2e/run.sh --browser` (all of the above)
- M1-41 · done · Update architecture docs and current state to match what was built

Hardening found during M1 (with M1-40)
- M1-42 · done · A lost `welcome` must not strand a runtime: previous token stays valid until the new one is used
- M1-43 · done · Runtime that goes silent: `last_heartbeat_at`, `runtime_lost` handling in the clock loop
- M1-45 · done · Chat survives a reload (snapshot timeline, older events by page); names of people, `Approval.callId`, sign-in error pages, reasons in words, limits before creation

## M2 · First real harness and provider

- M2-01 · done · Claude Code harness adapter: headless turns and live approval over stream-json control messages; tool rules; resume; clean child environment — recorded-fixture unit tests plus a live test profile
- M2-02 · done · Codex harness adapter over `codex app-server` (same contract) — brought forward from M4, shares the work
- M2-03 · review · Antigravity harness adapter (print mode, denied-action handling; ACP approval if quota allows) — brought forward from M4
- M2-04 · done · Compute adapter calls take a provider context with resolved credentials; worker updated (M1-24)
- M2-05 · done · Daytona compute adapter with capability flags, idempotency key, labels, backstop timeout re-arm, verified destroy
- M2-06 · done · Runtime bootstrap on a real machine: ship the runtime bundle and harness CLIs, start it, dial out (M2-05)
- M2-07 · blocked · A cloud VM reaching a control plane that runs on a laptop needs an inbound path to that laptop (a public tunnel). Not built: needs the owner's decision, see blockers.md B8 (M2-06)
- M2-08 · done · `packages/secrets`: envelope-encrypted store, references only, rotate and revoke (ADR 0011)
- M2-09 · done · Provider profiles API and onboarding UI for Daytona: validate without provisioning, capabilities, versions, disable (M2-08, M2-05) — tested against a fake Daytona server and in the demo; not with a real Daytona key
- M2-10 · done · Harness accounts API and UI: API key and stored-subscription modes per ADR 0008; per-turn injection (M2-08, M2-01) — stored subscriptions run with the real Claude Code and Codex on the local provider; API keys were tested with fakes only
- M2-11 · done · Restore context with a pinned-summary step for long conversations (M1-24) — an extract made without a model (ADR 0019); fake harness on the local provider only, no real harness has been given one
- M2-12 · done · Live walk-through: Claude Code on Daytona under an explicit budget, through the hosted control plane; cleanup verified against Daytona's inventory; secret scan of logs, database and disk
- M2-13 · done · Antigravity on hosted machines, connected by signing in: a pinned version installed from Google's storage with its checksum, "Sign in with Antigravity" in the dialog for a harness account through the vendor's own CLI in a service of its own, signing in again for an account, and Antigravity in the default of the hosted stack (owner's request of 2026-12-30, decision 0032). — the owner signed in with a real Google account on the hosted installation, and real turns with two models, a command, an interrupt and a subagent ran on Daytona at `4bf2e1d`. Not tried: EC2 and Railway. After M2-03, M8
- M2-14 · done · Antigravity does what the other harnesses do: images, approval of commands, files and connector calls, reading commands in the plan mode, progress and tokens of subagents, commands in the background with their output and a stop, the limits of the plan after a turn (owner's request of 2026-12-30, decision 0034). — the adapter speaks `agy acp`; each was tried with the real CLI 1.6.6 without network, or replays its answers. By the owner's decision of 2026-12-30 the gate, the end-to-end tests and the browser passes were not run, only the tests of what changed. With a real login all of it worked on the hosted installation: at `fa1fb4b`, and the connectors at `54b7cd1`, after a correction, with a call that waited more than three minutes for a person. Two improvements that this led to work there at `3f8d22c`: a long result of a connector is shown instead of the name of its file, and the CLI reads its own files about connectors without a question. After M2-13, M9-11, M11-09

## M3 · Connectors

- M3-01 · done · Connector catalogue, session gateway and wiring into turns: grants, policy, approvals, credentials per user, stdio connectors, denial events — a previously unseen MCP server works for two users as each of them, revocation blocks the next call (M2-08)
- M3-02 · done · Connector pages in the web app: catalogue, credentials, tool policy, session connectors, refusals in words (M3-01)
- M3-03 · done · Real harness CLIs through the product gateway, including how long each waits for an approval — Claude Code and Codex on the local provider (M3-01)
- M3-04 · done · OAuth sign-in for connectors, through the api and renewed by the gateway; tried against our own test server only, not with a real provider (M3-01)
- M3-05 · done · Secret sources (typed in, Vault, AWS role) read for every turn, and the credential endpoint in the machine; tried with a real Vault in development mode and a stand-in for AWS STS, not with AWS or a real harness (M3-01)
- M3-06 · done · Pages for OAuth sign-in and secret sources: setup with a client form, sign-in and out per person, sources with their check, what sessions get, the choice per session — signed in through our own test server and used a typed-in value in a real browser; the forms for Vault and AWS were tested against a fake API and in the demo only (M3-04, M3-05)

## M5 · Settings and governance

- M5-01 · done · Settings registry, resolution, routes with preview, history and rollback, enforcement, quotas, budget, usage records, members and invitations — locks, caps, preview, audit and rollback pass through the API; a budget stops new sessions
- M5-02 · done · Settings, usage and member pages in the web app — settings with preview, history and rollback, checked in a browser against the real stack (M5-01)
- M5-03 · done · Approval timeout of connector tools from the session's settings — a changed setting applies to connector approvals of new sessions, and open sessions keep theirs (M5-01)
- M5-04 · done · The usage page shows the sessions that the quotas count, and the rollback dialog shows the preview of the API — component tests and the demo for both; in a browser against the real stack only the rollback of an organization's setting (M5-02)

## M6 · API, webhooks and automation

- M6-01 · done · API tokens, public API with OpenAPI document, inbound webhooks, signed outbound events, pools of harness accounts, management MCP endpoint — retries, webhooks and account rotation pass against the product, including duplicate deliveries and an empty account pool (M5-01, M3-01)
- M6-02 · done · Pages in the web app for tokens, pools, webhooks with their deliveries, and event subscriptions (M6-01) — tokens and a webhook were created and removed in a real browser against the real services; pools, event subscriptions and lists of deliveries were tested against a fake API and in the demo only
- M6-03 · todo · Real vendor errors against the classification that makes an account of a pool rest; only the documented texts are tested (M6-01)

## M4 · More providers

- M4-01 · done · EC2 and Railway compute adapters, offered by the API and used by the worker — live against both providers: create once per key, bootstrap, an echo turn, deadline backstop, verified destruction; EC2 also stop and start. The control-plane stub ran inside each machine (B8)
- M4-02 · done · After a resume the worker starts the runtime again on providers whose pause keeps only the disk — tested with the local adapter and real runtime processes; not run on a live EC2 instance (M4-01)
- M4-03 · done · EC2 and Railway in the provider pages of the web app, with what each needs and can do — checked with invented data only, not against either provider (M4-01)
- M4-04 · done · A session on a machine at EC2 and one at Railway, through the public API of the hosted control plane, and opened in the web app after its end — Claude Code only

## M7 · Remote access and rollout gates

- M7-01 · done · Remote access relay and web terminal — a grant, a single-use ticket and two sockets that meet in the api; every trigger cuts a real shell on the local provider; ports through the API, their page is M7-07 (decision 0018)
- M7-02 · todo · Native SSH and VS Code Remote SSH through the relay; needs a helper on the user's computer that opens the WebSocket (M7-01)
- M7-03 · todo · A page for a VNC desktop; needs a desktop in the machine image, the `port` relay is its transport (M7-01)
- M7-04 · done · Terminals and ports on Daytona, EC2 and Railway — a page and 5 MB read through a port of a machine at each, over the API; the page for ports came later (M7-07)
- M7-05 · done · The five rollout gates as tests, `pnpm test:gates`, with what they claim and measured in [rollout-gates.md](../development/rollout-gates.md); on the local provider with the fake harness only, and the limits listed there stay open (M7-01)
- M7-06 · done · Metrics of api, worker and gateway, and one request ID through all logs, see [operations.md](../development/operations.md); no dashboards or alert rules, and never scraped by a real Prometheus (M7-05)
- M7-07 · done · Ports page: a Ports panel in a session opens HTTP servers of its machine in tabs, each at a host name of its own (decision 0024) — with the local provider only; the hosted stack has no name and certificate for it yet (M7-01)
- M7-08 · done · Smooth terminals: keys are shown before their echo, a flood of output stops at once with Ctrl+C, a broken connection comes back with nothing lost, and search, copy, font size and distance in the bar (decision 0030) — measured on the local provider with an added delay, and on Daytona through the hosted installation, 180 ms away (M7-01)

## M8 · Hosted control plane

- M8-01 · done · The control plane on one public machine: production Compose stack behind Caddy, one generated administrator, bundle and install scripts, see [hosted.md](../development/hosted.md) — checked offline with `e2e/hosted.sh`, installed on EC2 and upgraded there once (decision 0020)
- M8-02 · done · Deploy to the sandbox account and run the cloud walk-throughs — Claude Code on Daytona, EC2 and Railway and Codex on Daytona passed; the fix on `fix/hosted-logs` runs on the instance and is not merged; owner: coordinator (M8-01)
- M8-03 · done · A connector called from a cloud machine through the public gateway — Claude Code on Daytona and EC2 with a public server without sign-in; not tried on Railway, with Codex, or with a credential (M8-02)
- M8-04 · done · The first turn after a pause on Daytona waited 15 s for the runtime to notice that its connection was dead — it now notices the pause from its clocks and connects at once: 6.5 and 7.0 s to the first words instead of 20.6 (M8-02)
- M8-05 · done · In every turn with a connector the gateway answers Claude Code's first request with 400 and the CLI carries on — it is a `server/discover` probe for MCP 2026-07-28, which the gateway does not speak; 400 is the prescribed answer and makes the CLI go on with `initialize`. Kept, pinned with a test, documented in [components.md](../architecture/components.md#connector-gateway), and the reason is now in the log. Codex starts with `initialize` (seen in the runs of M8-03)

## M9 · Models, modes, limits, cost and moving sessions

- M9-01 · done · Model and reasoning effort, and the permission modes auto (now the default), ask and plan, chosen in the composer and the API, with settings, locks, transcript and audit (decisions 0021, 0022) — tested with the fake harness end to end and with the CLIs' arguments offline; with real models on the hosted stack Claude Code ran in all three modes and Codex in auto and ask, both with a chosen model; nothing of it was run with Antigravity's CLI
- M9-02 · done · Usage limits of subscriptions, and a cost dashboard for API keys: tokens by turn and model, a price list as a setting, reports by model and account, limits with each account and in the chat (decision 0023) — tested with the fake harness end to end and with the real CLIs offline against stand-ins; tokens and limits of real subscription turns were seen for Claude Code and Codex on the hosted stack; no cost was compared with an invoice because there is no API key (M9-01)
- M9-03 · done · Change the provider of a session: `POST …/sessions/:id/move`, a dialog in the menu of the session, the old machine given up at once and destroyed at its own provider, the next message on a new machine with the conversation restored (owner's request of 2026-12-29) — tested between two profiles of the local provider, with failures of either; and with Claude Code from Daytona to EC2 and back on the hosted stack
- M9-04 · done · Starting a chat without a form: a page that is only a composer, with project, harness, model, mode and provider chosen already and small pickers to change them; typing and Enter creates the session and sends the message. Connectors, secrets and title are behind "More"; a missing account or project is solved in place; the API chooses the provider profile by rule when none is named. Replaces the dialog (owner's request of 2026-12-29) — tested with the fake harness end to end and in a real browser
- M9-05 · review · Budgets for money: a limit by month on what turns with API keys cost, for the organization, each project and each person, as settings; checked when a message is accepted and again before its turn starts, a warning in the chat at 80%, bars on the usage page (decision 0027) — warning and refusal were tested with the fake harness only, because no real API key exists (M9-02). On the hosted stack a budget is shown and does not stop turns with a subscription
- M9-06 · review · An account of a pool rests until the time at which its limit resets, when the harness says it, and the pages say until when and why; otherwise as before, one minute that doubles — tested with synthetic frames of a runtime: pools hold API keys only, for which no real CLI has been seen to report a time (M9-02)
- M9-07 · review · Tokens of a turn that ended without a final report (machine lost, session ended, stopped) count with what its harness said on the way, once, and the usage pages say that it can be more — what Claude Code reports for each message is taken from the documentation of the Messages API and not checked with the real CLI (M9-02)
- M9-08 · review · Fix: the OpenAPI document describes the two routes of a machine's pages (M7-07)
- M9-09 · review · Fix: in plan mode the saved plan is shown as "Save plan", not as a file that was written (M9-01)
- M9-10 · done · Limits of now: opening the limits of a plan asks the vendor, with the last known numbers in sight; the gauge has no percentage; the chat names the account of the session (decision 0029, owner's request of 2026-12-30) — Codex only, on the hosted installation with a real login; a setup token of Claude Code was tried for real and is refused (403, scope `user:profile`), so there the numbers stay those of the last turn, as for Antigravity
- M9-11 · done · Models of Antigravity: choosing the model and its effort, the model that answered under each answer, and tokens by model, as for the other harnesses (owner's report of 2026-12-30, decision 0033). — two models, their efforts and the default answered in one chat on the hosted installation at `4bf2e1d`, each named with its tokens. The two corrections that this found work there since `fa1fb4b`: the sentence for a model that the plan lacks when an effort is chosen, and a model for every token in a turn with a subagent. Not verified: the models that need a paid plan. After M2-13, M9-01
- M9-12 · done · Live limits of Antigravity: opening the limits runs `agy usage --json` in the sign-in service, which has the CLI, with the stored login of the account (decisions 0029, 0032, 0034). — tests of the adapter, the service and the api with a stand-in for the program. With a real login on the hosted installation at `0591a97`: the answer took 7 s, a minute after a turn, and the panel said that it is of now. After M2-14

## M10 · Repositories

- M10-01 · review · GitHub out of the box: people connect their account (GitHub App with tokens of the user, or a fine-grained personal token), pick a repository and a branch for a session, and the runtime clones it before the first turn. Git in the machine asks for a token of that one repository each time (decision 0025). Public repositories by address need no account. A fake git host keeps the offline path. Tested with the fake host, and a public repository by address on Daytona and EC2; a private repository with a fine-grained token on Daytona and EC2, reading only (2026-12-29, `HOSTED_CHECK=private-repository`) — the App, pushes and git on Railway's image need a check with the owner's GitHub App (slug, client ID, client secret; no private key)
- M10-02 · review · From a cloned repository to a pull request: a branch per session, the changes in the details of the session, commit and push from there, a pull request with the person's account, and GitLab behind the same contract (decision 0026). Bitbucket is left out. The list of changes, what is in a file and a local commit of the agent were seen on Daytona with a public repository of GitHub. Commit with an author, push and pull request were tested with the fake git hosts only — needs a check with a real repository at GitHub and at GitLab

## M11 · Chat add-ons

- M11-01 · done · Images in chat: attach, paste or drop images into the composer, shown as thumbnails in the message and the transcript; each harness adapter passes them to its CLI in the form it accepts (Claude Code and Codex both take image input) and the composer refuses them where the harness or model takes none. Stored outside the event rows, tenant-scoped, with size and type limits as settings. Built for Claude Code, Codex and the fake harness; Antigravity takes none. Decision 0028 (owner's request of 2026-12-29) — seen by the real models of Claude Code and Codex on Daytona in PNG, JPEG, WebP and GIF, with real accounts on the hosted stack at `7c7b435`
- M11-02 · review · Mobile-friendly web app: every page usable on a phone-width screen, with the sidebar as a drawer, the chat and composer (chips, model and mode pickers, approvals) sized for touch, settings tables turned into lists, dialogs as full-height sheets, and the terminal and ports usable or clearly marked as desktop-only. Checked in the browser pass at a phone and a tablet viewport (owner's request of 2026-12-29, for later) — nothing is desktop-only: the terminal covers the conversation on a phone and has a row of keys. Seen in Chromium with a touch screen at 390 and 820 pixels, not on a real phone, so neither the on-screen keyboard nor Safari was tried
- M11-03 · done · Details of a session in a column on the right of the chat instead of dropdowns in the header: environment, connectors, secrets, ports and usage; a sheet on narrow screens (owner's request of 2026-12-29) — also with real accounts on the hosted stack at `7c7b435`, where no secret was offered and pages of ports are not set up; both ran on the local stack
- M11-04 · done · Clearer choices for a new session: one picker for harness and model beside the permission mode in the composer, and one line below it for repository, compute provider, connectors and project, with the rest behind an icon (owner's request of 2026-12-30) — also with real accounts on the hosted stack at `7c7b435`
- M11-05 · done · Reasoning effort that nobody has to look for: the button shows it after the model, and the menu has it in a row below the models that never scrolls, with its levels beside it (in its place on a phone). At first only a few models, the others behind "More models"; the same menu for a new session and in a chat (owner's request of 2026-12-30) — the chosen effort was in the session, the turn and the journal, with real accounts on the hosted stack at `7c7b435`
- M11-06 · todo · Images that the agent makes, such as screenshots and charts, shown in the conversation. After M11-01
- M11-07 · todo · Other files with a message (PDF, text, archives), put into the workspace of the machine. After M11-01
- M11-08 · todo · Generating images on request in the chat. After M11-06
- M11-09 · review · What runs in a session: subagents as cards with what they do now and everything they did, background commands with their output, an indicator beside the composer and a section in the details that list what runs and what ended, and a way to stop one. Work in the background keeps its turn open. The same after a reload and when the machine is gone. Decision 0031 (owner's request of 2026-12-30) — seen on the hosted installation with real models of Claude Code and Codex. Missing: two corrections for Claude Code that this found, on the hosted installation (the message that ends a command was not answered; a command that a subagent waits for was listed). Antigravity with a real model was seen there with M2-14.
- M11-10 · done · Markdown in messages: the box styles code, code blocks, bold and italic while somebody types, with the keys that a code block needs, in a session and for a new one; sent messages are rendered like answers; every message can be copied as it was written (owner's request of 2026-12-30)
- M11-11 · done · Tokens of one turn by kind, on the line below its answer: input, read from and written to the cache, output, total, and the cost if the turn has one. What a harness did not report is called that (owner's request of 2026-12-30)
- M11-12 · done · A new chat without "More options": no title, which comes from the first message, and no list of limits. Optional secrets are a choice in the line below the composer, where a project has any (owner's request of 2026-12-30)

## M12 · Brand and polish

- M12-01 · done · Brand from the owner's logo: the originals in `assets/brand/source`, everything else made from them by `scripts/brand/generate.sh`: favicon, app icons, manifest, social picture, the components `BrandMark`, `BrandLogo`, `BrandSpinner` and `BrandWorking`, the loading screen in `index.html`, the look of Dex's sign-in page, and the accent colour as tokens. Used in the sidebar, on every page outside of an organization, for loading and working, and in the empty lists of sessions and audit. The product sends no emails, so there is none to brand. See [brand.md](../product/brand.md) (owner's request of 2026-12-30) — also in Chromium on the hosted stack at `7c7b435`
- M12-03 · done · Navigation as people know it from the Claude and Codex web apps, so nobody has to learn it: the left sidebar starts with New chat and Search, then the sessions themselves, newest first, grouped (pinned, then by project or by day), each with its status, a menu to rename, pin, archive, and unread or waiting-for-approval marks; the list loads as it scrolls and the open session is marked. Settings, the organisation switcher, theme and the person's own menu sit at the bottom. The sidebar collapses to icons and is a drawer on a phone, with a shortcut to toggle it. The separate Sessions page stays for searching and filtering everything, Audit and Gallery move behind Settings or the bottom menu. The layout idea is taken, not the look of those products (owner's request of 2026-12-30; before M12-02, after the brand) — also with real accounts on the hosted stack at `7c7b435`; paging was not seen there, for want of sessions
- M12-02 · review · After M12-01: one pass over the whole web app for a crisp, seamless feel, from the first page and sign-in to every settings page: page and panel transitions, popovers, sheets and dialogs, lists that change, streaming text, skeletons instead of jumps, focus and hover states, all short, consistent (shared durations and easings as tokens) and only where they help; none when the system asks for reduced motion; checked in the browser pass in light, dark, desktop and phone (owner's request of 2026-12-30) — one set of motion tokens in `packages/ui`, a test that refuses others, and no new library. Checked in Chromium only; how it feels on a real phone or a slow machine was not tried
- M12-04 · review · A small moving picture for each thing that goes on in a session: a computer that opens its eyes while a machine starts or wakes up, an hourglass while a message is queued, a wrench while a tool is called, the symbol with a light in its stems while the agent works; in the conversation and in the sidebar, in both themes, still for people who ask for less motion. "Work at risk" in the list of sessions is only its symbol, and a tooltip for mouse, keyboard and finger says when the machine will be destroyed and what is lost (owner's request of 2026-12-30) — seen on the hosted installation with a mouse, in both themes. Missing: the picture for waking up there, and a finger on a real phone
- M12-05 · review · While something goes on in a session, a soft light goes over the words beside the small picture, once in each of its rounds: "Working", "Queued", "Waiting for the machine", a machine that starts, a tool or a subagent that runs. The pictures stay as they are. `StatusText` in `packages/ui`, styles only; plain text for people who ask for less motion and for screen readers (owner's request of 2026-12-30) — seen moving in both themes on the hosted installation, faint on "Running". Missing: a real phone, Safari and Firefox
- M12-06 · review · (its layout with two indicators is superseded by M12-07) Two states of a session, shown apart wherever a session is listed or open: what it does (working, needs approval, queued, background tasks, idle, failed, archived) and what its machine does. The machine is the small computer of M12-04 with a picture for each status. In All sessions two fixed columns, in the sidebar two marks, in the bar of a session and in its details both with words. Lists get `state` from the API, derived from the turns and approvals (owner's requests of 2026-12-30: "cute little icons" for running, paused and shut down, and "the session state should show the session is actually running or active and one for its VM") — the full set was not run on the last commit, by the owner's decision of 2026-12-30: gate and browser run passed there, the demo pass only one commit before
- M12-07 · review · One status of a session, drawn as its machine, instead of the two of M12-06: needs approval, failed, working, queued or background tasks, else what the machine does. Four more pictures of the small computer; the ones there were did not change. The warning that a machine will be destroyed follows the status, and shows 48 hours before, in the list and in the chat. Lists get `turnFailure` from the API. See [conventions.md](../development/conventions.md#ui) (owner's request of 2026-12-30) — the full set was not run, by the owner's decision of 2026-12-30: only format, lint, type check and the tests of what changed. Seen on the hosted installation (Daytona, real accounts, 2026-12-31) with all three harnesses: one mark in the bar and in the sidebar, "Running", with "Machine running · agent is idle" in the tooltip. Missing there: the other states side by side, and the warning in the list
- M12-08 · review · The scripted harness does not exist outside of development: no list, setting or form of a hosted installation has it, and no session can be started with it, unless `YOKE_ENABLED_HARNESSES` names it. Old sessions stay readable (owner's request of 2026-12-30) — the full set was not run, by the owner's decision of 2026-12-30
- M12-09 · review · Checks in GitHub Actions in two tiers: what a change affects, or the full set for changes to several areas; the policy is in `docs/development/testing.md` (owner's decision of 2026-12-30) — every branch is checked when it is pushed; the full set passed in every job
- M12-10 · review · Depth, motion and feedback in the whole app (owner's request of 2026-12-31): surfaces, heights, durations and curves as tokens for both themes, with a test that refuses others; sheets that follow a finger; lists, tabs and numbers that move to their new state; renaming, pinning and archiving shown before the server answers, with a way back; a note without a network; 44 pixels under a finger. The rules are in [brand.md](../product/brand.md#depth-and-motion) — checked with component tests and in CI in Chromium with invented data, in both themes, on a desktop, a tablet and a phone. Missing: the hosted installation, a real phone, Safari and Firefox

## M13 · Repositories

Owner's request of 2026-12-30. The decisions will be in records 0035 and 0036.

- M13-01 · review · One set of components for every wait in `packages/ui` (`LoadingLine`, `LoadingRows`, `BusyMark`, and `cloning` for `StatusGlyph`), used in the whole web app, with a test that refuses any other way to draw one
- M13-02 · review · A connection that explains itself: the exact permission that a token lacks, single sign-on, renamed repositories, classic tokens, trying an account, replacing its token, and one endpoint that finds a repository by anything that somebody pastes. Verified against the fixture of a git host; at GitHub, reading only, trying an account and finding a repository by four kinds of address (`repo-connect`). Missing at GitHub: single sign-on, a renamed repository, a classic token, replacing a token
- M13-03 · review · One dialog to add a repository, for a new chat, a webhook, a skill and a running session: search or any address, account and branch, keyboard and phone. It adds one at a time and marks those that are there already — a new chat and a running session on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: the dialog for a webhook and for a skill, and a phone
- M13-04 · review · Several repositories in a session, cloned side by side, with changes, commits, pushes and pull requests of each — cloned side by side, each with its own changes, on the hosted installation (Daytona, real accounts, 2026-12-31) with all three harnesses. Missing: pushes and pull requests at a real host
- M13-05 · review · `git.repositoryAccess`: whether a machine may sign in for the chosen repositories only, or for all that the account reaches. Enforced where the credential is given out. After M13-04 — `selected` on the hosted installation (Daytona, real accounts, 2026-12-31) with all three harnesses. Missing there: `account`
- M13-06 · review · Adding and removing a repository while a session is open, from its details and the composer. The agent hears of it with the next message, git's access ends at once, and files are deleted only when somebody says so — added and removed with its files on the hosted installation (Daytona, real accounts, 2026-12-31) with all three harnesses. Missing there: that git's access has ended
- M13-07 · review · The harness and the terminal start in the first repository, with every harness, also after a pause and on another provider — every harness starts there on the hosted installation (Daytona, real accounts, 2026-12-31). Missing: after a pause and on another provider, with a real machine
- M13-08 · review · The agent can always push and open a pull request: git signs in for its own commands too, and `gh pr create` works without the program of the vendor — on the hosted installation (Daytona, real accounts, 2026-12-31) `gh pr view` answers with all three harnesses, and `list`, `status` and `auth status` with Claude Code. Missing: a push and a pull request at the real GitHub, for which no repository was named
- M13-09 · review · How far a clone is, as git reports it, in the conversation and the details, and trying again after a failure — missing: a real repository that is large enough to show progress

## M14 · Workspace viewers

- M14-01 · review · Files of a session in the browser: a tree that loads folder by folder, search, file view with previews, limits as settings (owner's request of 2026-12-30). Decision 0037 — tree, search, a text file and a change by the agent on the hosted installation (Daytona, real accounts, 2026-12-31) with Claude Code; the tree with all three harnesses. Missing there: previews of other kinds of file, and the limits
- M14-02 · review · Commits and changes: history of a branch or a file, a commit, and the files compared with the base or the last commit, unified or side by side. After M14-01 — commits and changes, also side by side, in two repositories on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: the history of one file
- M14-03 · review · Outputs of a session, which stay after its end: branches, pull request, commits not pushed, ports, images and artifacts. After M14-01 — commits not pushed and artifacts, also after the end, on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: a pull request of a real host, images and ports among the outputs
- M14-04 · review · Artifacts: the folder that `YOKE_OUTPUTS` names and the tool `register_artifact`, with copies in the control plane. After M14-03 — the folder on the hosted installation (Daytona, real accounts, 2026-12-31), also for a file that somebody just asks for. Missing there: `register_artifact`
- M14-05 · review · The panel beside the chat, a sheet on small screens, with links to every place. After M14-01 — beside the chat on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: the sheet on a small screen
- M14-06 · done · The steps `files-view`, `history-view` and `outputs-view` of `e2e/hosted-live.sh` with Claude Code on Daytona, in a session with two public repositories. `outputs-asked` failed there at first: a file that somebody simply asked for went into the repository. The agent is told where outputs go since, and the step passed at `fc462b4` on 2026-12-31

- No number yet · review · One panel beside the conversation in place of the details and the workspace: five tabs, one home for each thing (owner's request of 2026-12-31); opened from the header, with one width and its own surface after the second look. [What moved where](../product/session-panel.md) — component tests, and the pages of the demo in CI in both themes on a desktop, a tablet and a phone. Missing: on the hosted installation; its scripts are adapted and have not run

## M15 · Remote access

- M15-01 · review · Terminals: several in tabs, there again after a reload, waiting while the machine starts or sleeps, and nothing lost that was typed before the shell was there (owner's request of 2026-12-30) — tabs and a reload on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: a terminal that is opened while the machine starts or sleeps
- M15-02 · review · Ports: servers on the machine are found and announced with a button to open them; addresses that stay the same; private to people who could open the port, or public where an admin allows it; QR code. Decision 0038 (owner's request of 2026-12-30) — found, announced, opened and private on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: a public port and the QR code
- M15-03 · done · Pages of ports on the hosted installation without a setting: names below `ports-<host>`, certificates at the first visit for open pages only. Decision 0038 — on the hosted installation (Daytona, real accounts, 2026-12-31): 6 to 11 seconds at the first visit, which the new tab explains, and refused for names of ended and unknown pages
- M15-04 · review · SSH through the control plane: shell, commands, SFTP, ports to the person's computer; a name for one click or a key of the person. Decision 0039 (owner's request of 2026-12-30) — shell, SFTP, a name and a key on the hosted installation (Daytona, real accounts, 2026-12-31), and a port through `ssh -D`
- M15-05 · review · Open in editor: one click from a session to VS Code in the directory of the session (owner's request of 2026-12-30) — VS Code 1.151.1 for Linux opened a session on the hosted installation (Daytona, 2026-12-31), in a container with a virtual screen. Missing: a click on a person's own computer, where the browser hands the link to the editor
- M15-06 · review · Check the hosted installation with real machines: `HOSTED_STEPS=terminal-tabs,ports-auto,ports-private,ssh-endpoint` passed on Daytona with Claude Code on 2026-12-31. The first three passed again at `fc462b4`, where the new tab says "Opening port 4173" and why it takes about ten seconds. `ssh-endpoint` passed again at `9a2cccd`, as an editor uses it. VS Code on a person's own computer is left
- M15-07 · review · One-time SSH names can be turned off, so that only registered keys open a session; names from before end at once (owner's request of 2026-12-31). Decision 0039, point 8. After M15-04
- M15-08 · review · SSH access in the details of a session: who, how, since when, until when, and open connections, with End access for each and for all (owner's request of 2026-12-31). Decision 0039, point 9. After M15-04

## M16 · Desktop

- M16-01 · review · The desktop of a machine in the browser: installed and started when somebody opens it, relayed like a terminal, with watching, clipboard, governance, audit and the idle clock. Decision 0040 (owner's request of 2026-12-30) — installed, started and cut off on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: watching only, the settings, the idle clock
- M16-02 · review · The view beside the chat: noVNC loaded when needed, three sizes, full screen, keys for a phone, reconnecting, a picture of the screen in the next message. After M16-01 — the view and a picture in the next message on the hosted installation (Daytona, real accounts, 2026-12-31). Missing there: a phone, full screen, reconnecting
- M16-03 · review · The offline path: the local provider's machines have a desktop, the scripted harness opens a window on it, stand-ins for tests. After M16-01
- M16-04 · review · Checked on real machines: `desktop-open` and `desktop-cutoff` on Daytona, with the times of the installation. EC2 has not been tried, only its system in a container. After M16-01
- M16-05 · review · Open HTTP and HTTPS sign-in links from desktop terminals using the session browser. New Terminal tabs and SSH processes also inherit the browser launcher after Desktop starts. Offline regression covers both `BROWSER` and the fallback `xdg-open`. Hosted OAuth remains unverified.
- M16-06 · review · One desktop Firefox controlled by agent-browser in isolated sessions, including first use before the viewer opens. See decision 0049. Checked at Daytona with the three harnesses, and at Railway and EC2 with two of them each. The note and the words of a waiting command are newer than that.
- M16-07 · review · Taking the browser of a session and handing it back, the agent's request for a person, links of programs in the conversation, and a setting for agents. Decision 0052. After M16-06. Checked at Daytona with the three harnesses, and at Railway and EC2 with two of them each. The note and the words of a waiting command are newer than that.
- M16-08 · review · The desktop view: one menu, keys that browsers keep, a field to paste into, picture quality, a window of its own, how good the connection is, and the time of the first installation. After M16-02. Not tried on a real phone.

## M17 · Skills

- M17-01 · review · Skills as records of the platform: scopes, versions, settings, audit, row-level security, API (decision 0041)
- M17-02 · review · Import from an upload, a zip file or a folder of a git repository, pinned to a commit
- M17-03 · done · Delivery to the machine with each turn, and a format for each of Claude Code, Codex, Antigravity and the scripted harness — checked with the real CLIs and a stand-in for the model, and with real models of all three on Daytona
- M17-04 · review · Skills in the web app: settings pages, choice for a new session, section in the details, note in the chat — the choice, the section and the note on the hosted installation (Daytona, real accounts, 2026-12-31) with all three harnesses. Missing there: the settings pages
- M17-05 · done · Proof that connectors and skills work with every harness: offline with the real CLIs, and on a hosted installation with Daytona and real models (`e2e/gallery/hosted-skills.mjs`), with all three harnesses (2026-12-31)

## M18 · Connections

- M18-01 · review · Connections: what was "Secrets" in the web app, with ways to sign in that store no credential, a last use, and settings for the allowed kinds and the longest life of credentials. Decision 0042 (owner's request of 2026-12-30)
- M18-02 · review · AWS role: trust in the installation's own identity (OpenID Connect) or a stored key, session tags, a session policy, and a profile for AWS programs that ends with the turn. After M18-01 — against a stand-in for STS that checks the signature. Real AWS is not verified: it needs an administrator of the AWS account to do the two steps that the page of the connection shows (`docs/development/setup.md`, "An AWS role without a stored key")
- M18-03 · review · Vault: sign-in with the installation's identity, a short-lived token for the session, and revocation when the turn ends or the connection is turned off. After M18-01 — against a real Vault, also from the hosted installation. Missing: the same after the correction for named policies, because the Vault of that check is gone
- M18-04 · review · Private networks over WireGuard, joined when a machine starts and left when it sleeps. Decision 0043. After M18-01 — against the WireGuard of a real kernel in containers, and on the hosted installation with a machine of AWS EC2, the only provider whose machines can join. Missing: joining again after a pause
- M18-05 · review · AWS IAM Identity Center: a person signs in from the app with a code, chooses an account and a permission set, and sessions get new keys for every turn. After M18-02 — against a stand-in that follows the documented API only. No real Identity Center has been tried; the steps for it are in `docs/development/setup.md`, "AWS through the Identity Center"
- M18-06 · review · Connections of one person, for their own sessions only: a fixed value, an AWS role or AWS Identity Center. After M18-01 — in tests and the demo, not on the hosted installation
- M18-07 · review · A connection that fails does not stop a turn unless sessions need it; the conversation, the agent, the panel and administrators are told; expiry where AWS says it; leaving one out of a session; the same for skills, plugins, connectors and git accounts. Decision 0042, points 12 to 16. After M18-05 — tests, and the offline stack with a stand-in for the Identity Center. Missing: a real Identity Center, and a real machine without its private network

## M19 · Harness versions and provider profiles

- M19-01 · review · Always the latest harness: a harness version in a provider profile is an exact one or `latest`, a switch for each harness that is off by default, and new profiles start with the supported versions (owner's request of 2026-12-30) — checked with the unit and integration tests and the provider form in Chromium with invented data; the install functions ran against the real registries in a container. On the hosted installation (Daytona, real accounts, 2026-12-31) each of the three was installed as `latest` and answered; Codex was newer than the supported version. Missing: EC2 and Railway (M4-03)
- M19-02 · review · Delete provider profiles: refused while a machine, turn, webhook or setting needs one, leftover machines destroyed before its credentials are revoked, and **Remove anyway** to skip that. Decision 0046 (owner's request of 2026-12-30) — checked with the integration tests of the database, the api and the worker that belong to it, and in a browser on the hosted installation (Daytona, 2026-12-31): refused while a session has a machine, and gone otherwise. Missing there: a leftover machine, **Remove anyway**, and a webhook or a setting in the way
- M19-03 · review · Rename provider profiles, on their page and with `PATCH …/provider-profiles/:id` (owner's request of 2026-12-31) — checked with the tests that belong to it and in CI with invented data. Missing: on the hosted installation

## M20 · Plugins

- M20-01 · review · Plugins as records of the platform: read from a repository, a marketplace file or an upload; shown with everything they run before anything is stored; a word for what runs, again when an update changes it; scopes, seven settings, audit, row-level security, API. Decision 0047 (owner's request of 2026-12-31)
- M20-02 · review · Delivery with each turn to Claude Code, Codex, Antigravity and the scripted harness: skills, commands, subagents, hooks through one runner that never gives rights, MCP servers over stdio. After M20-01 — with the real CLIs and a stand-in for the model
- M20-03 · review · Plugins in the web app: pages in the settings, choice beside the message box and in the details, commands after `/`, lines in the chat for hooks and commands. After M20-01
- M20-04 · review · MCP servers with an address: offered as "connector of plugin X", through the gateway, with the address checks, the rules and the permission to add connectors; their secrets as references. After M20-02. Done when a remote server of a plugin is called through the gateway, is refused for a private address, and is gone with the plugin
- M20-05 · review · Proof on a hosted installation with real models of all three harnesses (`e2e/gallery/hosted-plugins.mjs`): the start hook of superpowers is seen, a command from the menu works, a skill is used, a tool of a bundled server is called, and all of it is gone after switching off. After M20-03 and a deployment

## M21 · Previews and artifacts of vendors

- M21-01 · review · Previews in Files and Outputs: HTML apart from the product, film and sound in parts, tables, trees, notebooks, logs with colours, a card for the rest; full screen and a new tab. Decision 0048 (owner's request of 2026-12-31) — tests of the api with the local provider, component tests, a hostile page in Chromium in CI, and `HOSTED_STEPS=previews-view` on Daytona with Claude Code on 2026-12-31, also after the end of the session. Missing: Safari, Firefox, real phones, and film in H.264, which the browser of the tests cannot play
- M21-02 · blocked · Artifacts of claude.ai from Claude Code by default, under the approval rules, with a link in the chat and among the outputs. The vendor leaves them off for `-p` and the Agent SDK, and asks for a full `/login` instead of the stored token; a real session is not offered the tools; see decision 0048. Next: the owner decides
- M21-03 · review · What Codex and Antigravity have at their vendors: hosted sites from ChatGPT and Codex, nothing found for the CLI; no link for artifacts of Antigravity. Nothing built. Decision 0048

## Without a milestone

- review · Background work, first part (owner's request of 2027-01-01): agents and commands with what they use, the whole output of a command, and what the machine itself sees running — [decision 0051](../architecture/decisions/0051-background-work.md). Checked with real child processes, recordings of the CLIs and the scripted harness. Missing: real sessions.
- review · Background work, second part (owner's rule of 2027-01-01): a message never waits for background work and never ends it, with any harness, model or mode; Stop ends the main agent alone; only what runs now is listed. Also stopping a subagent of Antigravity, **Stop all**, writing to a subagent of Antigravity, **Bring into the conversation**, and the questions of an agent as a form. Seen with real models of all three on the hosted installation; missing there: the faults that this found, after their fix.
- todo · Enforce selected-repository GitHub access for sessions using pasted personal access tokens. Keep the token in the control plane and verify the VM can clone selected private repositories and is refused access to other private repositories the token can reach. Deploy the combined changes after verification.

- review · Connectors ask in the mode Auto too, answers that count for the session or always, and the page of a connector shows what happens in each mode (reported by the owner, 2027-01-01) — [0022](../architecture/decisions/0022-auto-by-default.md). Missing: a real connector in a real session
- review · [Session panel](../product/session-panel.md) (2027-01-01) — one compact line of four tabs at every width, every kind in Agent with "None" where it has nothing, and Repositories always there with **Add repository**. Pull requests and artifacts moved into Overview without an Outputs tab (owner's request); branches and commits not pushed are in Changes → Commits. Checked with component tests and the demo in CI. Missing: a look on the hosted installation and on a real phone
- review · The settings in one layout: five groups beside the page, a page of their own on a phone, a search over pages and rules, and the same header, lists, forms and danger zone everywhere; no change of what they do (owner's request of 2026-12-31) — [settings-layout.md](../product/settings-layout.md). Checked with component tests and the demo in Chromium at desktop and phone width. Missing: a look on the hosted installation and on a real phone
- review · The actions of a session in one menu, in the sidebar, in All sessions and in the bar of a session, and several sessions at once in All sessions (owner's request of 2026-12-31) — [navigation.md](../product/navigation.md). Only routes that existed. Missing: a look on the hosted installation and on a real phone
- review · Waking a paused machine, starting a new one and pausing without a message, from the status, **Terminal**, **Desktop**, the panel and the menu of a session; and **Clear conversation** (`/clear`) (owner's requests) — [0050](../architecture/decisions/0050-machines-without-messages.md). Missing: real providers, a real harness after a clear, and a look on the hosted installation
- review · MCP servers that a person adds to Claude Code on the machine work in chats, those of a repository are offered (owner's request) — [0053](../architecture/decisions/0053-mcp-servers-of-the-harness.md). Missing: Codex, Antigravity, a real model, and a look on the hosted installation
- todo · MCP servers that the harness connects to itself, with one sign-in per person for all sessions (owner's request) — 0053

## M4 onwards

Broken down as each milestone nears. Epics are listed in [../product/roadmap.md](../product/roadmap.md).
