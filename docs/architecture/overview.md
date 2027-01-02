# Architecture overview

Yoke Plane is a multi-organization control plane for coding-agent sessions. A user opens a session in the web app; the platform gives that session its own isolated VM, runs a chosen agent harness inside it, streams the conversation back, and tears the VM down on a schedule the platform controls. Harnesses, compute providers, git hosts and tool connectors are pluggable.

This document is the entry point. Details live in:

- [components.md](components.md) — services, packages, adapter interfaces, the in-VM runtime protocol
- [session-lifecycle.md](session-lifecycle.md) — state machines and sequences
- [database.md](database.md) — schema, tenancy, indexes, migrations
- [api.md](api.md) — HTTP, streaming and webhook contracts
- [security.md](security.md) — trust boundaries, tenancy, secrets, audit
- [infrastructure.md](infrastructure.md) — containers, Compose, deployment, observability
- [decisions/](decisions/) — Architecture Decision Records

The [original brief](../Managed-Agents-Architecture.md) states the intent from before development. Where it differs, this set describes what is built, and the decision records say why.

## What measurements fixed

Before development, the three harnesses were run on Daytona, EC2 and Railway. What was measured turned several open questions into constraints. Each one shapes a component below.

| Finding | Consequence |
| --- | --- |
| No provider's idle or lifetime timer follows the product rules (work inside a VM is invisible to them; resume moves deadlines; EC2 has none) | The **session controller owns both clocks**. Provider timers are set only as a backstop. |
| No harness can resume a session once its files are gone | **Conversation history is stored outside compute** and replayed into a new harness session after a VM is replaced. The platform's session ID is its own. |
| Provider exec calls time out (about 60 s on Railway, 300 s on Daytona) and cannot carry live approvals | An **in-VM runtime** dials out to the control plane and drives the harness locally. Providers are only asked to create, bootstrap, pause, resume and delete. |
| Headless harness modes can only pre-approve tools; live approval needs each harness's long-lived protocol | Harness adapters speak the long-lived protocol where one exists and expose one approval model to the platform. |
| Two of three harnesses pass their whole environment to child tools | The harness gets a **minimal environment** with what its turn needs, and stdio connectors run on the gateway (ADR 0015), never in the VM, through a clean-environment wrapper. |
| A VM's creation-time environment cannot be changed after sleep | Nothing that expires is placed in creation-time environment. |
| Open SSH tunnels outlive expired grants and removed firewall rules | Remote access goes through a **relay in the api** that can cut a live connection ([ADR 0018](decisions/0018-remote-access-relay.md)). |
| A connector denial reaches the agent only as "tool unavailable" | Denial reasons are **gateway events**, shown by the dashboard, not inferred from the harness. |
| Providers differ in idempotency (key, client token, unique name) and in what they can do (pause, SSH, VNC, memory caps) | Compute adapters declare **capabilities**; the controller rejects a session spec a provider cannot meet before launch. |
| Cleanup failed once because it depended on one runner's clock | Cleanup is a **reconciling loop** driven from the database, safe to run from any worker, never a one-shot. |

## System context

```mermaid
flowchart LR
    user([User browser])
    ext([API client / webhook sender / external MCP client])
    idp[(OIDC identity provider)]

    subgraph plane[Control plane]
        web[web · SPA]
        api[api · HTTP + SSE]
        worker[worker · session controller]
        gw[gateway · MCP connector gateway]
        signin[sign-in · vendors' programs, optional]
        db[(PostgreSQL)]
    end

    subgraph vm[Session VM · one per active session]
        rt[runtime · dials out]
        h[agent harness CLI]
        tools[project containers]
    end

    cp[(Compute provider API)]
    up[(Upstream MCP servers)]
    git[(Git host)]
    src[(Vault, AWS)]
    llm[(Model provider)]

    user --> web --> api
    ext --> api
    api <--> idp
    api <--> db
    api --> signin --> llm
    api --> git
    api --> src
    worker <--> db
    gw <--> db
    worker --> cp
    cp -. creates .-> vm
    rt == outbound WebSocket ==> api
    rt --> h --> llm
    h --> tools
    rt -- clone, push --> git
    h -- MCP over HTTP --> gw --> up
    user -. terminal, port, SSH, desktop .-> api
    rt -. one more WebSocket for each of them .-> api
```

Solid arrows are request paths. The double arrow is the control connection between a VM and the control plane. A terminal, a port, an SSH channel or a desktop adds one of its own. The VM opens all of them. The control plane never needs an inbound route to a VM.

## Request paths in one paragraph each

**Sign-in.** The SPA redirects through the api to the OIDC provider of the installation. The api verifies the ID token, finds or creates the user, resolves memberships, and sets an HTTP-only session cookie. Every later request carries the active organization; the api rechecks membership and role each time.

**A message.** The SPA posts a message to a session. The api appends it to the session's ordered history in PostgreSQL inside the same transaction that enqueues a `turn` job, and returns. The worker picks the job up, makes sure the session has a running VM (provisioning or resuming if needed), and tells the api, which sends the turn to the in-VM runtime over its WebSocket. The runtime drives the harness and streams events back; the api persists them to the session's event log and fans them out over SSE to any connected browser.

**A tool call.** The harness calls a connector through the gateway's session-scoped URL. The gateway resolves the session to its organization, user and policy, asks for approval if policy requires it (an approval record the dashboard shows and the user answers), attaches the user's own upstream credential, forwards the call, and writes an audit entry.

**A terminal, a port, SSH or the desktop.** The SPA asks for a grant and opens a WebSocket with its single-use ticket. The api asks the runtime to dial a second WebSocket for it and passes bytes between the two. Pages of ports arrive at host names of their own, and SSH at a port of its own, but both take the same way. When the grant, session, machine, sign-in, role or setting changes, the api is notified and closes both ends.

**A repository.** A person connects an account of a git host; its tokens go to the secret store. A session names up to ten repositories, which the runtime clones side by side before the first turn. Whenever git needs to sign in, a helper asks the runtime, and that the api, which checks everything again and gives out a token, for that one repository where the host can do that. The session works on a branch of its own. The runtime reports what changed, and commits and pushes when the owner asks; the api opens the pull request.

**Skills, plugins and connections.** They are records of the platform. For each turn the api names the versions of the skills and plugins, which the runtime fetches and the harness adapter writes where its CLI looks. Connections are read from Vault or AWS at the same moment and given to that turn; the rest of the machine gets them over the same channel while it runs ([ADR 0057](decisions/0057-values-on-the-whole-machine.md)). A connection that fails is left out, and the conversation says so, unless it is marked as needed.

**Idle and expiry.** The worker's clock loop reads sessions whose idle or lifetime deadline has passed, as computed from platform-recorded activity, and pauses or destroys their VMs through the compute adapter. A reconciler compares what the database says should exist with what each provider reports and repairs differences in both directions.

## Design principles

1. **The database is the source of truth; providers are reconciled to it.** Intent is written before any external call, and every external call is idempotent or followed by reconciliation.
2. **Adapters are thin and declare what they cannot do.** Harness-specific and provider-specific behaviour stays behind two interfaces. The dashboard contract does not change when an adapter is added.
3. **Tenancy is enforced twice.** Application code scopes every query by organization, and PostgreSQL row-level security refuses rows from another organization even if application code forgets.
4. **Secrets move as references.** Only the secret store sees raw values. They are resolved at the last moment, for one session, into the memory of its machine.
5. **Offline first.** Fake harness, fake provider and a local identity provider run the whole product on one machine with no cloud account. Billable adapters require an explicit profile and budget.
6. **One PostgreSQL, until measurement says otherwise.** Data, queue, idempotency and audit live in one database. See [ADR 0003](decisions/0003-postgres-as-queue-and-store.md).

## What is not built

This set describes what exists. What is only intended says so where it stands: the [production topology](infrastructure.md#production-topology-target), a prepared image for session machines, traces, and sign-in rules of a single organization. [Current state](../progress/current-state.md) says what was verified and where, and the [roadmap](../product/roadmap.md) what is open.
