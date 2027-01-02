# Components

## Deployable services

| Service | Path | Responsibility | Talks to |
| --- | --- | --- | --- |
| **web** | `apps/web` | Single-page dashboard. No business rules; renders what the api returns. | api |
| **api** | `apps/api` | Authentication, tenancy context, REST resources, SSE streams, webhook ingress, the management MCP endpoint, runtime WebSocket endpoint, relay for terminals, ports, SSH and desktops. Gives out the secrets of a turn. Stateless, except for the sockets it holds. | PostgreSQL, identity provider, git hosts, Vault and AWS, sign-in |
| **worker** | `apps/worker` | Session controller: job consumer, provisioning, turn dispatch, idle and lifetime clocks, reconciliation, delivery of events to subscribers. Stateless; several may run. | PostgreSQL, compute provider APIs, subscribers |
| **gateway** | `apps/gateway` | MCP connector gateway: session-scoped endpoint, tool catalogue, policy, approvals, upstream credentials, audit. | PostgreSQL, upstream MCP servers |
| **sign-in** | `apps/sign-in` | Runs the vendors' own programs: to sign in, which connects a subscription or a [connector of a harness](#connectors-of-a-harness), and to read the limits of a plan ([ADR 0032](decisions/0032-harness-sign-in.md), [0029](decisions/0029-live-limits.md)). Optional. Has no key, no database and no route from outside; only the api reaches it. | the vendors and MCP servers, through the programs |
| **runtime** | `apps/runtime` | Runs inside each session VM. Dials out to the api, runs harness turns, relays events, approvals and interrupts. Holds no long-lived secrets. | api (outbound only), local harness CLI |

The api and worker are separate processes built from shared packages. They scale independently: api by request load, worker by active sessions.

## Packages

```
packages/
  contracts          zod schemas and types for every API payload, event and runtime message. The only package web may import from the server side.
  domain             Pure rules, no IO: session and VM state machines, clock arithmetic, settings resolution, policy checks, restore budgeting.
  db                 SQL migrations, Kysely types, repositories. Every repository method takes a tenancy context.
  config             Environment parsing and validation.
  harness-adapters   One adapter per harness + the fake harness. Runs inside the runtime.
  compute-adapters   One adapter per provider + the local provider. Runs inside the worker.
  git-hosts          One implementation per git host (GitHub, GitLab): signing in, listing repositories, credentials, pull requests. Used by the api.
  secrets            SecretStore interface with the envelope-encrypted PostgreSQL implementation, the identity of the installation,
                     and the sources of secrets for sessions (typed in, Vault, AWS, WireGuard).
  oauth              The OAuth client for connectors and git hosts: discovery, registration, PKCE, renewal.
  ui                 The component system (Radix primitives, Tailwind, our theme tokens) used by web.
  testing            Fixtures, builders, throwaway-database helpers.
```

Dependency rule: `domain` imports nothing but `contracts`, packages never import apps, and `web` imports only `contracts` and `ui`. Lint checks the first; for the others the `package.json` of each package lists what it may import. The diagram leaves out `config`, which reads the environment.

```mermaid
flowchart BT
    domain --> contracts
    db --> domain
    secrets --> db
    oauth --> secrets
    githosts[git-hosts] --> oauth
    harness[harness-adapters] --> contracts
    compute[compute-adapters] --> domain
    ui --> contracts
    api --> githosts & harness & compute
    worker --> secrets & compute
    gateway --> oauth
    runtime --> harness & domain
    signin[sign-in] --> harness
    web --> ui
```

## Compute adapter

A compute adapter makes and destroys isolated machines. It does not run turns. As measured on Daytona, EC2 and Railway, the common surface is small:

```ts
interface ComputeAdapter {
  readonly kind: string;                    // 'daytona' | 'aws-ec2' | 'railway' | 'local'
  // Every call takes the provider context: the profile and its credentials, resolved for this call.
  capabilities(ctx: ProviderContext): Promise<ComputeCapabilities>;
  validateProfile(ctx: ProviderContext): Promise<ProfileValidation>;   // never provisions

  // Idempotent on machineKey: a repeat returns the same machine.
  create(ctx, req: { machineKey: string; lifetimeDeadlineAt: Date }): Promise<MachineRef>;
  get(ctx, ref: MachineRef): Promise<MachineObservation | null>;       // authoritative
  // Find everything this platform created, for reconciliation. May lag behind `get`.
  list(ctx): AsyncIterable<MachineObservation>;

  pause(ctx, ref): Promise<void>;           // keep disk; memory kept only if capabilities say so
  // Providers reset their own timer on resume, so resume re-arms the backstop.
  // After a pause that keeps only the disk, the caller must follow resume with bootstrap.
  resume(ctx, ref, lifetimeDeadlineAt: Date): Promise<Backstop>;
  // For machines that outlive the longest timer the provider accepts in one call.
  rearmBackstop(ctx, ref, lifetimeDeadlineAt: Date): Promise<Backstop>;
  destroy(ctx, ref): Promise<void>;         // machine, disk and network resources; idempotent

  // Start the runtime inside a fresh or restarted machine. Idempotent: a live runtime with the
  // same token is left alone. The only "exec" the platform asks of a provider.
  bootstrap(ctx, ref, boot: RuntimeBootstrap):
    Promise<{ started: boolean; timings: Record<string, number>; waitedFor?: string[] }>;

  // Only with capabilities.privateNetworks: puts the machine in exactly these WireGuard networks.
  joinNetworks?(ctx, ref, networks: PrivateNetwork[]): Promise<NetworkReport[]>;
}

interface ProviderContext {
  profile: { id: string; kind: string; config: unknown };
  credentials: Record<string, string>;      // from the CredentialResolver; never logged
}
type Backstop = { firesAt: Date | null; refused?: string };

interface ComputeCapabilities {
  isolation: 'vm' | 'microvm' | 'process';   // 'process' is the local dev provider only
  pause: 'memory' | 'disk' | 'none';
  maxLifetimeSeconds: number | null;         // provider ceiling, e.g. Daytona 86400 per timeout
  egressPolicy: boolean;                     // can block or allow-list outbound traffic
  nestedContainers: boolean;
  privateNetworks: boolean;
  desktop: boolean;
  idempotency: 'key' | 'unique-name' | 'none';
  maxCpu: number; maxMemoryMib: number;
  harnesses: string[] | null;                // CLIs that new machines have; null: only the image knows
}
```

`machineKey` is `<sessionId>:<generation>`. Each adapter maps it to what its provider offers: an idempotency key on Daytona, a client token on EC2, a unique name on Railway. Every created resource also carries the key as a tag, label or name so `list` can find orphans.

Adapters set the provider's own timer as a backstop (deadline plus a margin) and never rely on it.

A provider may say that a machine runs, and a moment later that it does not yet, or not name its address. So `bootstrap` looks again for up to 30 seconds (`packages/compute-adapters/src/ready.ts`) and reports what was missing in `waitedFor`, which the worker logs with `runtime started`. After that it fails with a `ComputeTimeoutError`, and the worker tries the same machine twice more before it counts the boot as failed. A machine that is paused, stopped or gone fails at once.

The `local` adapter starts the runtime as a child process of the worker. It exists so the whole product runs offline. It reports `isolation: 'process'` and the api refuses to use it outside development.

## Harness adapter

A harness adapter runs inside the runtime and turns one harness CLI into a common stream.

```ts
interface HarnessAdapter {
  readonly kind: string;                       // 'claude-code' | 'codex' | 'antigravity' | 'fake'
  capabilities(): HarnessCapabilities;         // liveApproval, interrupt, resume, authModes, permissionModes,
                                               // images, plugins, background
  models(): ModelCatalogue;                    // what the CLI offers, read from it once per version
  // Write harness configuration for this turn: gateway endpoint, tool policy, credentials.
  prepare(ctx: TurnContext): Promise<void>;
  // Run one turn. Yields events; accepts approvals and interrupts while running.
  run(turn: TurnInput, control: TurnControl): AsyncIterable<HarnessEvent>;
}

type HarnessEvent =
  | { type: 'session.started'; harnessSessionId: string }
  | { type: 'message.delta'; text: string }
  | { type: 'message.completed'; text: string; final: boolean }
  | { type: 'tool.requested'; callId: string; server: string; tool: string; args: unknown; activityId?: string }
  | { type: 'tool.completed'; callId: string; ok: boolean; text?: string; error?: string }
  | { type: 'approval.required'; approvalId: string; callId: string; server: string; tool: string; args: unknown; activityId?: string }
  | { type: 'activity.started'; activity: ActivityStart }
  | { type: 'activity.message'; activityId: string; text: string }
  | { type: 'activity.output'; activityId: string; tail: string }
  | { type: 'activity.progress'; activityId: string; tokens?: number; model?: string }
  | { type: 'activity.ended'; activityId: string; status; ending; exitCode; result }
  | { type: 'agent.state'; state: 'working' | 'waiting' }
  | { type: 'limits.reported'; limits: PlanLimits }
  | { type: 'usage.reported'; modelUsage: ModelUsage[] }
  | { type: 'turn.completed'; ok: boolean; denied: string[]; usage?: Usage; modelUsage?: ModelUsage[] }
  | { type: 'turn.failed'; error: string; modelUsage?: ModelUsage[]; limit?: LimitHit };
```

Known quirks the adapters absorb (seen with the real CLIs): Codex emits no closing event on interrupt, so the adapter synthesises `turn.failed` from the exit; Antigravity ends its turn when a person declines an action, so the adapter sends a second prompt that tells the agent to go on ([0034](decisions/0034-antigravity-over-acp.md)).

`turn.start` carries the model, the reasoning effort and the permission mode of the turn ([0021](decisions/0021-model-choice.md), [0022](decisions/0022-auto-by-default.md)). The adapter turns them into the arguments of its CLI, for every turn, because the CLIs remember different things about a resumed conversation. The table is in the [README of the package](../../packages/harness-adapters/README.md).

What a turn used comes as `modelUsage`, one item for each model and only for this turn, although Claude Code and Codex count over the whole resumed conversation. While a turn runs, `usage.reported` gives its total until then: from the messages in the stream of Claude Code, from `thread/tokenUsage/updated` of Codex and from `usage_update` of Antigravity. It counts only for a turn that ends without a final report, because it was interrupted, its CLI broke off, or the platform gave its machine up. Whoever ends a turn records its tokens once, in the same transaction (`recordTurnCost` in `packages/db`), and a report that arrives later is dropped. Limits of a plan come as `limits.reported`, as far as the CLI says them by itself ([0023](decisions/0023-reported-cost-and-limits.md)). `unreported` names the counts of the cache that a CLI said nothing about, so that a 0 there is not taken for "none". The api adds the price and stores both. When somebody opens the limits, the api also asks the vendor through `readLimits` of the adapter (Codex), or lets the vendor's program do it in the sign-in service through `readLimitsWithCli` (Antigravity). Claude Code has neither ([0029](decisions/0029-live-limits.md)).

| | Tokens | Model | Cost | Limits of a plan |
| --- | --- | --- | --- | --- |
| Claude Code | yes | each one, subagents too | yes, at list price | 5 hours and 7 days with every answer; no name of the plan |
| Codex | yes | the one of the turn | no | every window with its reset, and the plan |
| Antigravity | yes, with subagents | the one of each answer, from the CLI's own records ([0033](decisions/0033-models-of-antigravity.md)) | no | each window with its reset, with a stored login |

Images of a message come as files in `TurnInput.images`. How the CLI gets them is up to the adapter, and `capabilities().images` says whether it can: all three can ([0028](decisions/0028-images-in-postgresql.md)).

A harness whose vendor has a sign-in for the command line can implement `startSignIn`: it starts that program, returns the address to open, and takes the code. Only the sign-in service calls it. Antigravity has one. The same service calls `readLimitsWithCli`, for a harness whose login only its own program may use.

The fake harness is scripted: it echoes, asks for a tool, waits for approval, can be told to run long or fail. Every dashboard state can be reached with it offline.

### What runs next to the agent

Subagents and commands in the background are **activities** ([0031](decisions/0031-activities-next-to-the-agent.md)). Each adapter turns what its CLI says into the same events; `RunningActivities` in `packages/harness-adapters` decides from them when the turn is over. What each harness reports is in the [README of the package](../../packages/harness-adapters/README.md#what-runs-next-to-the-agent).

The runtime also sees what runs without being told: every harness gets `YOKE_AGENT_WORKDIR` in its environment, which all that it starts inherits, and `apps/runtime/src/processes.ts` lists the process groups that have it. Their list, the whole output of a command and the end of a process are questions to the machine like those about its files ([0051](decisions/0051-background-work.md)).

```mermaid
sequenceDiagram
    participant H as CLI
    participant R as runtime + adapter
    participant A as api
    participant D as PostgreSQL
    participant B as browser
    H-->>R: a subagent, a command
    R-->>A: activity.started
    A->>D: tx: session_activities (domain), event activity.updated
    A-->>B: activity.updated
    H-->>R: its calls, texts, output
    R-->>A: tool.requested, activity.message, activity.output (activityId)
    A-->>B: the same, shown inside its card
    H-->>R: the main agent's answer
    R-->>A: message.completed, agent.state waiting
    Note over R,A: the turn stays open
    opt a person stops one
        B->>A: POST …/activities/:id/stop
        A->>D: stopping, event activity.updated
        A->>R: activity.stop
    end
    opt another message while that runs
        A->>R: turn.message, with its images and its choice
        R-->>A: message.taken, and the answer
        A->>D: its turn is joined, event turn.joined
        Note over R: what runs goes on
    end
    H-->>R: it ends
    R-->>A: activity.ended, turn.completed
    A->>D: tx: end what is left, then the turn
```

## Runtime protocol

The runtime opens one WebSocket to `api` at `/runtime/v1/connect`, authenticating with a short-lived bootstrap token that the worker minted for that machine generation. The api exchanges it for a connection bound to (organization, session, generation).

```mermaid
sequenceDiagram
    participant W as worker
    participant A as api
    participant R as runtime (in VM)
    participant H as harness
    W->>A: (via DB) job: dispatch turn
    R->>A: connect(bootstrapToken)
    A-->>R: hello(sessionId, generation)
    A->>R: turn.start(turnId, input, restoreContext?, policy, secrets[for this turn])
    R->>H: prepare + run
    H-->>R: events
    R-->>A: event(turnId, seq, HarnessEvent)
    A->>A: persist event, fan out SSE
    R-->>A: approval.required
    A->>R: approval.resolve(approvalId, allow|deny)
    A->>R: turn.interrupt(turnId)
    A->>R: activity.stop(turnId, activityId), turn.message(turnId, messageId)
    R-->>A: turn.completed
    R-->>A: heartbeat(working: true|false)
```

Messages are defined in `packages/contracts/src/runtime.ts`. Rules:

- Events carry a per-turn sequence number. The api acknowledges the highest persisted one; after a reconnect the runtime resends from there. Persisting is idempotent on (turn, seq).
- `heartbeat.working` is how the controller knows an agent is busy. It is the platform's activity signal, replacing provider timers.
- Secrets arrive only inside `turn.start`, `environment.set` and in answers to `credentials.request`. Those of a turn are held in memory for that turn, and are passed to the harness process environment through the clean-environment launcher. They are never written to disk unless a harness can only read a file, in which case the file is removed when the turn ends.
- If the socket drops, the turn keeps running; the runtime buffers events to a bounded local spool and resumes delivery.

- **After a pause** the runtime replaces its connection at once. A pause that keeps the memory can cut every connection without telling either side (seen on Daytona), and the api may send the next turn to the dead one; it is sent again on the new one. The runtime knows from its clocks, which jump, that it was frozen. A terminal, a desktop or a port that was asked for over the dead one is asked for again too, with another token. The machine may be dialling with the first one at that moment, so either works, once. Whoever opened it waits for up to 30 seconds and sees that it is connecting.
- **Tokens.** Every `welcome` carries a fresh `resumeToken` that the runtime presents on its next reconnect, so a dropped socket never needs a new bootstrap. The token of the `hello`, bootstrap or resume, stays valid until that successor is presented or it expires, because a `welcome` can get lost. Presenting a token revokes the machine's older ones and any other successor of the same token, so of two parties that hold successors only the first to come back keeps access. A refused handshake gets a `rejected` frame (`bad_token`, `unsupported_protocol`, `machine_gone`) and the runtime stops instead of retrying.

### Secrets for a turn

What a turn starts without is worked out in one place for all kinds, `apps/api/src/availability.ts`: it compares what is missing now with `session_unavailable` (`availabilityChange` in `packages/domain`) and writes the events. `unavailable` in `turn.start` becomes the note for the agent (`apps/runtime/src/unavailable-note.ts`). Skills and plugins that the runtime could not fetch come back as `packages.reported`.

A private network is a source without values: the worker joins it with `ComputeAdapter.joinNetworks` before the runtime starts, and again in the job `vm.networks` when something changes (`apps/worker/src/controller/networks.ts`, [ADR 0043](decisions/0043-private-networks.md)).

Bindings give a session the values of secret sources ([ADR 0017](decisions/0017-dynamic-secret-sources.md)). Everything that is special about a kind of source is behind `SecretSource` in `packages/secrets/src/sources`: `resolve()` gives named values, their end and what can end them before that ([ADR 0042](decisions/0042-connections.md)), `check()` finds out whether that would work. The login of a connection to AWS IAM Identity Center is kept, renewed and ended by `apps/api/src/aws-sign-ins.ts`.

```mermaid
sequenceDiagram
    participant S as Vault or AWS STS
    participant A as api
    participant DB as PostgreSQL
    participant R as runtime (in VM)
    participant H as harness and its tools

    Note over A,R: a turn is due, also after the machine slept
    A->>DB: bindings of the session, credentials of their sources
    A->>S: read, at most 10 s, no transaction open
    S-->>A: values and when they end
    A->>DB: audit; same bindings? mark the turn as dispatched
    opt a source cannot be read and is not needed
        A->>DB: event resource.changed, once; audit
    end
    alt a source that sessions need cannot be read
        A->>DB: the turn fails and names the source
    else
        A->>R: turn.start(secretEnv, credentials, unavailable)
        R->>R: open 127.0.0.1 with a random port and token
        R->>H: start with the values, the address and the token
    end
    H->>R: GET /v1/environment or /v1/aws
    R->>A: credentials.request(turnId, kind)
    A->>DB: does this turn run on this machine? bindings now
    A->>S: read again, unless it was read less than 10 s ago
    A-->>R: credentials.result(values, expiresAt)
    R-->>H: values
    H-->>R: the turn ends
    R->>R: close the port, forget the values
```

### Values for the whole machine

[ADR 0057](decisions/0057-values-on-the-whole-machine.md) has the decision. `MachineEnvironment` (`apps/api/src/runtime/environment.ts`) belongs to one connection of a runtime that said `environment` in its `hello`. It works out what the machine should have, from the bindings of the session, its GitHub connection, the settings and the role of its owner (`machine-access.ts`), and sends the whole set when that changed or something in it is about to end. `SessionEnvironment` (`apps/runtime/src/session-environment.ts`) puts it in place, and `environment-file.ts` writes what the shells read.

```mermaid
sequenceDiagram
    participant DB as PostgreSQL
    participant A as api
    participant R as runtime (in VM)
    participant S as shells, editors, programs

    R->>A: hello(environment)
    A-->>R: welcome(environment): values are on their way
    A->>DB: what should be there? sources, settings, role
    A->>DB: environment_at, audit with names
    A->>R: environment.set(revision, variables and ends, notices)
    R->>R: memory, and a new file on a memory file system
    R-->>A: environment.applied(revision)
    S->>R: read the file before the next command
    Note over DB,R: a connection, right or setting changes
    DB-->>A: NOTIFY rights_changes
    A->>R: environment.set with what is left
    Note over DB,R: the machine is about to sleep
    DB-->>A: NOTIFY runtime_control (machine is pausing)
    A->>R: environment.set, empty
    R-->>A: environment.applied
    A->>DB: environment_at is null, so the worker pauses it
```

### Credentials for git

git in the machine is configured with a helper that knows nothing but the socket of the runtime ([ADR 0025](decisions/0025-git-credentials-on-demand.md)).

```mermaid
sequenceDiagram
    participant G as git (harness, terminal, runtime)
    participant H as helper
    participant R as runtime
    participant A as api
    participant DB as PostgreSQL
    participant X as git host

    G->>X: fetch or push
    X-->>G: 401
    G->>H: get (protocol, host, path)
    H->>R: the same, over a socket of mode 0700
    R->>A: git.credentials.request
    A->>DB: session, machine, repository, account, owner, settings
    alt allowed
        A->>X: a token for this repository, unless one is younger than 10 min
        A->>DB: audit
        A-->>R: git.credentials.result
        R-->>H: user name and token
        H-->>G: over a pipe
        G->>X: again, signed in
    else
        A-->>R: refused, and why
        R-->>H: nothing
        H-->>G: git fails
    end
```

A session can have several repositories, cloned side by side ([ADR 0036](decisions/0036-several-repositories.md)). `git.repositoryAccess` decides what "allowed" means in the diagram: only a repository of the session (`selected`), or whatever the account of its owner reaches at its host (`account`). The api reads the setting at every request, so a change counts at once and for every machine.

Repositories come and go while a session is open:

```mermaid
sequenceDiagram
    participant W as Web
    participant A as API
    participant R as Runtime
    W->>A: add a repository
    A->>A: rules, row "pending", event repository.added
    alt the machine runs
        A->>R: repository request "clone"
        R->>A: git asks for its credential, as above
        R-->>A: outcome: cloned, or why not
        A-->>W: event repository.status
    else
        A->>R: the next turn has it, and clones it first
    end
    Note over R: the next message tells the agent what changed
    W->>A: remove it
    A->>A: removed_at, event repository.removed: no credential from now on
    A->>R: request "forget", with or without its files
```

A clone between turns has a lane of its own in the runtime, so a turn can go on; clones run one after the other. A runtime from before this did not say `repositories` in its `hello`: it is never asked, and clones with the next turn.

When the host refuses a token that git was just given, git tells the helper, and the next request asks for a fresh one. That also renews what the person authorized, or finds out that it ended.

The agent opens a pull request the same way ([ADR 0035](decisions/0035-commands-for-the-agent.md)). `gh`, or `glab`, in front of its PATH is a small program that only passes on its arguments:

```mermaid
sequenceDiagram
    participant H as Agent
    participant R as Runtime
    participant A as api
    participant G as Git host
    H->>R: gh pr create, over a local socket
    R->>R: read branch, commits and what is pushed
    R->>A: pull_request.request (turn, text, changes)
    A->>A: turn, owner, settings, account
    A->>G: open the pull request as the owner
    A-->>R: pull_request.result
    R-->>H: its address
```

### Images of a turn

`turn.start` lists the images of the message: ID, name, type and size. A runtime that can fetch them says `images: true` in its `hello`; for an older one the api fails the turn with a sentence instead of leaving them out.

```mermaid
sequenceDiagram
    participant R as runtime
    participant A as api
    participant H as harness
    A->>R: turn.start(images: [id, name, type, bytes])
    loop each image, up to 512 KiB at a time
        R->>A: image.request(turnId, attachmentId, offset)
        A-->>R: image.result(data)
    end
    R->>H: run with files in .yoke/images/<turnId>/
    H-->>R: end of the turn
    R->>R: delete the files
```

The api answers only while the turn is the one that this machine works on, and only for images of its message. A request that a lost connection swallowed is repeated. If an image cannot be had, the turn fails and says so.

### Files, history and artifacts

The runtime answers questions about the workspace when its hello says `workspace`. A question is a row first, so any api process can take the request and another can hold the machine.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as api
    participant D as PostgreSQL
    participant H as api with the machine
    participant R as runtime
    B->>A: POST …/workspace/query
    A->>D: workspace_requests (intent)
    D-->>H: notify
    H->>R: workspace.request
    R->>R: check the path, read, mask known secrets
    R-->>H: workspace.result
    H->>D: outcome
    D-->>A: notify
    A->>D: read the outcome and delete the row
    A-->>B: answer
```

After a turn, and before its closing event, the runtime offers what is new in the folder that `YOKE_OUTPUTS` names (`artifact.offer`, then `artifact.part`). The tool `register_artifact` of the gateway asks for one more file through the same table. The api checks the size, the room that the session has left and the SHA-256, and decides by the bytes what a file is.

### Who sends what to a runtime

Any api instance may hold a runtime's socket, so nothing is addressed to an instance. Delivery is derived from database state:

1. Whoever changes something a runtime should hear about (the worker after a machine is ready for a queued turn; the api after an approval is answered or an interrupt is requested) commits the change and sends `NOTIFY runtime_control '<organizationId>:<machineId>'`.
2. The api instance holding that machine's socket runs a **pump**: read what is due for that machine and send it. Due means: the oldest `queued` turn when no turn is active (sent as `turn.start`, then marked `dispatched`), answered approvals not yet delivered, interrupts requested and not yet delivered.
3. The pump also runs on every successful handshake, so anything that became due while the runtime was disconnected is sent on reconnect.

Delivery is at least once and every frame is idempotent at the runtime (a repeated `turn.start` for a known turn is ignored). Secrets are never stored in a command: the pump resolves secret references when it builds `turn.start`.

See [ADR 0005](decisions/0005-in-vm-runtime-dials-out.md).

### Terminals and ports

Interactive access is relayed by the api ([ADR 0018](decisions/0018-remote-access-relay.md)). The code is in `apps/api/src/access` (`hub` owns the grants of this process, `relay` pipes one pair of sockets, `policy` decides whether a grant may live), `apps/runtime/src/access.ts` and `terminal.ts`, and `apps/web/src/features/terminal`. The rules are in `packages/domain/src/access.ts`.

```mermaid
sequenceDiagram
    participant B as browser
    participant A as api
    participant DB as PostgreSQL
    participant C as api with the control channel
    participant R as runtime (in VM)

    B->>A: POST …/access { kind: terminal }
    A->>DB: role, owner, settings, machine? grant and ticket hash
    A-->>B: grant, ticket (30 s, once)
    B->>A: WebSocket …/access/:grantId/stream?ticket=…
    A->>A: Origin and cookie
    A->>DB: use the ticket, NOTIFY runtime_control
    DB-->>C: this machine has a grant to open
    C->>DB: make a token, once
    C->>R: access.open(grantId, kind, port, url, token, maxSeconds)
    R->>A: WebSocket /runtime/v1/access/:grantId with the token
    R->>R: start a shell, or connect to 127.0.0.1:port
    R-->>A: opened
    A-->>B: ready
    B->>R: input (binary), resize (text), through the api
    R->>B: output, through the api
    Note over DB: anything that takes the access away commits
    DB-->>A: NOTIFY access_changes
    A->>DB: may this grant live?
    A-->>B: ended(reason), close
    A-xR: close
    R->>R: kill the processes of the terminal
    A->>DB: audit: reason and byte counts
```

Pages of ports and SSH use the same relay: a page of a port ([ADR 0024](decisions/0024-pages-of-ports.md), [0038](decisions/0038-ports-in-one-click.md)) and SSH ([ADR 0039](decisions/0039-ssh-through-the-control-plane.md)).

```mermaid
flowchart LR
    subgraph person[The person's computer]
        tab[browser tab]
        ssh[ssh, sftp, editor]
    end
    subgraph plane[Control plane]
        caddy["proxy<br/>*.ports host :443"]
        front[page-front]
        sshd["SshFront :2222"]
        hub[hub and relay]
    end
    subgraph vm[Session machine]
        rt[runtime]
        srv["server on 127.0.0.1"]
        proc["shell, command, SFTP"]
    end
    tab -->|HTTPS, WebSocket| caddy --> front
    caddy -. "may this name have a certificate?" .-> front
    ssh -->|SSH| sshd
    front -->|grant: port| hub
    sshd -->|grants: exec, port| hub
    rt ==>|"one WebSocket out for each grant"| hub
    rt --> srv
    rt --> proc
    rt -. "machine.report: what listens" .-> hub
```

- **What listens:** `PortWatch` (`apps/runtime/src/listening-ports.ts`) reads `/proc/net/tcp` and `tcp6` and sends `machine.report` when something changed. `apps/api/src/runtime/machine-report.ts` stores it in `session_vms` and writes the event `ports.changed`. It also notes in `access_grants.server_gone_at` which pages lost their server; `AccessHub` ends those that follow it after 30 seconds, and makes the others private ([ADR 0038](decisions/0038-ports-in-one-click.md), points 7 to 11).
- **SSH:** `apps/api/src/access/ssh/server.ts` logs people in and opens a connection in the hub for each channel. `apps/runtime/src/process.ts` runs the process, `sftp.ts` serves files. The grants `exec` and `port` belong to the grant `ssh`, as those of a page belong to the page.
- A port in a browser tab goes through `page-front` ([ADR 0024](decisions/0024-pages-of-ports.md)): it takes HTTP requests for hosts below `YOKE_PORTS_URL` before the routes of the api see them, checks the cookie of the page, and opens connections in the hub, each a `port` grant that belongs to the `page` grant.
- `hello.access` lists what the machine can offer: `terminal` needs `script` and `stty`, `port` nothing.
- The runtime ends a connection by itself after `maxSeconds`, and when the api has not pinged it for a minute.
- `url` is the api's `YOKE_API_INSTANCE_URL`, or null for the address the runtime always dials. With more than one api it must lead to the process that holds the browser's socket.

What happens to a key and its echo ([ADR 0030](decisions/0030-typing-into-a-terminal-far-away.md)):

```mermaid
sequenceDiagram
    participant P as prediction (browser)
    participant E as emulator (browser)
    participant A as api
    participant R as runtime
    participant S as shell

    E->>A: "l" (binary), at once
    E->>P: typed "l", with the screen as it is
    P-->>P: draws "l" above the emulator, if this shell echoes
    A->>R: "l"
    R->>S: "l"
    S-->>R: "l", or something else
    R-->>A: the bytes
    A-->>E: the bytes. The api keeps them until they are drawn
    E->>P: the real screen
    P-->>P: as expected: draws less. Otherwise: draws nothing more
    E->>A: ack(bytes drawn), about every 64 KiB
    A->>R: ack
    Note over R,S: with 512 KiB not drawn, the runtime reads no more
    A--xE: the network goes away
    Note over A,S: the shell goes on until the window is full
    E->>A: the same address with resume=key and from=bytes received
    A-->>E: ready(new key, input received), then the output it missed
    E->>A: the input that did not arrive
```

- In `apps/web/src/features/terminal`, `terminal-link.ts` is the connection, `prediction.ts` the state machine without a screen, `screen-view.ts` and `prediction-layer.ts` connect it to the emulator, and `terminal-screen.tsx` is the emulator (xterm.js, drawn with WebGL where there is it). All of the emulator is loaded when somebody opens a terminal.
- The number beside "Connected" is the time to the machine and back: the browser pings the api, and the api adds its own ping to the machine.

### The desktop of a machine

The same relay carries a VNC connection ([ADR 0040](decisions/0040-desktop-of-a-machine.md)). The code of its own is in `apps/runtime/src/desktop`, `apps/web/src/features/desktop`, `packages/domain/src/desktop.ts` and `packages/compute-adapters/src/desktop-install.ts`.

```mermaid
sequenceDiagram
    participant B as noVNC in the browser
    participant A as api
    participant R as runtime
    participant I as installer (root)
    participant X as Xvnc, JWM

    B->>A: POST …/access { kind: desktop, viewOnly }
    A->>R: access.open(kind, window, viewOnly, clipboard)
    R->>A: second WebSocket
    opt the image has no desktop, first time only
        R->>I: a line into the FIFO
        R-->>B: preparing(installing)
        I->>I: apt-get: Xvnc, JWM, xterm
        I-->>R: state: ready
        I->>I: the browser, beside it
    end
    opt it is not on
        R-->>B: preparing(starting)
        R->>X: start, with two new passwords
    end
    R->>X: connect to the Unix socket, sign in to use or to watch
    R-->>A: opened
    A-->>B: ready
    X->>B: pictures, held back beyond 2 MiB that are not drawn
    B->>X: keys, pointer, clipboard
    B->>A: active, while somebody uses it
    Note over A,B: ends like a terminal, and when nobody uses it
```

- `hello.access` has `desktop` when the programs are there, or an installer that can get them.
- `Desktop` in the runtime starts one display for all who look, and keeps it until the machine ends. When it dies, the next one who opens it starts another.
- [Agent browser control](decisions/0049-shared-session-browser.md) can request the same display before a viewer connects. The first command waits for the browser and the controller. A closed browser restarts on the next request. `SessionBrowser` (`apps/runtime/src/desktop/browser.ts`) starts it, hands it links, closes it in good order, and ends the agent's connection when a person takes it or the turn is over.
- `SharedBrowser` (`apps/runtime/src/desktop/shared-browser.ts`) knows who has that browser, and whether the agent uses it ([ADR 0052](decisions/0052-taking-the-browser-of-a-session.md)). `BROWSER`, `xdg-open` and the like are one script there, which opens links in it and returns at once.
- From the next turn on, the harness has `DISPLAY`, so that what the agent starts is on the desktop.
- In the web app `desktop-panel.tsx` is the bar and the connection, `desktop-screen.tsx` the VNC client, `desktop-menu.tsx` what is not needed all the time, and `desktop-page.tsx` the desktop in a window of its own.

A sign-in that the agent needs:

```mermaid
sequenceDiagram
    participant C as agent-browser
    participant R as runtime
    participant A as api
    participant W as web app
    C->>R: ask "Please sign in"
    R->>A: machine.report(browser.asked)
    A->>W: browser.changed, shown with Open desktop
    W->>R: hold(true) on the desktop connection
    R->>A: machine.report(browser.held)
    Note over C,R: other commands of the agent wait, at most 90 s each
    W->>R: hold(false), or the connection ends
    R-->>C: done
```

- The stand-ins for tests without these programs are `vnc-server.ts` and `rfb-client.ts` in `packages/testing`.

## Skills of a turn

[0041](decisions/0041-skills.md) says why. The api sends the versions, never the content, with a turn:

```mermaid
sequenceDiagram
    participant A as API
    participant R as Runtime
    participant H as Harness adapter
    participant C as CLI
    A->>R: turn.start(skills: version, name, digest, size)
    loop for each that the machine does not have, in parts
        R->>A: skill.request(turn, version, offset)
        A-->>R: skill.result(bytes)
    end
    R->>R: checks the digest, keeps it in .yoke/skills
    R->>H: prepare(turn with its skills)
    H->>H: removes those of the last turn, writes these where the CLI looks
    H->>C: starts the turn
    C-->>H: opens a skill
    H-->>A: skill.used(name), once for each in a turn
```

- What differs between harnesses is a `SkillFormat` in `packages/harness-adapters`: the folder in the HOME, how a call opens a skill, and which calls only read.
- A skill that was removed while its turn waited is left out. When the api does not answer, or the bytes do not fit the digest, the turn fails instead of running without its instructions.
- A runtime says `skills: true` in its `hello`. An older one gets turns without them.

## Plugins of a turn

[0047](decisions/0047-plugins.md) says why. They reach the machine as skills do, with `plugin.request` and a cache in `.yoke/plugins`. Then the adapter writes the files, the subagents and the start of the MCP servers, and the hooks go through one runner:

```mermaid
sequenceDiagram
    participant C as Harness CLI
    participant R as Relay (Codex, Antigravity)
    participant H as Hook runner in the adapter
    participant P as Hook of the plugin
    H->>P: SessionStart, UserPromptSubmit, before the message
    P-->>H: context, or a refusal
    H->>C: context and message
    C->>R: PreToolUse (Claude Code: control request)
    R->>H: event over a socket of this user
    H->>P: the command, with the event as JSON
    P-->>H: answer
    H->>H: drops what would give rights
    H-->>C: refuse, ask, or nothing
    H-->>H: hook.ran for the chat
```

- `cli/plugins.ts` writes the files and expands commands, `cli/hooks.ts` runs hooks and judges answers, `cli/hook-relay.ts` is the way from a CLI that only starts commands. What differs is in `claude-code/plugins.ts`, `codex/plugins.ts` and `antigravity/plugins.ts`.
- MCP servers are started through `serve.mjs`, which takes the login out of the environment and fills in variables. Their name for the rules is `plugin_<plugin>_<server>`.
- Servers with an address do not get to the machine. `listSessionConnectors` adds the connectors that the session's plugins need to those that were chosen, so the api, the gateway and the tool list follow one rule. Which connector serves which server is decided by `connectorsForPlugins` in `packages/domain`, each time anew ([0058](decisions/0058-servers-of-plugins.md)). `apps/api/src/plugin-servers.ts` adds those that are missing and says what is not ready.
- Settings that switch off hooks or servers are flags of the turn. The runtime takes those parts out before an adapter sees the plugin.
- A runtime says `plugins: true` in its `hello`. An older one gets turns without them.

## MCP servers on the machine

[0053](decisions/0053-mcp-servers-of-the-harness.md) says why a turn also uses servers of the harness's own configuration.

```mermaid
sequenceDiagram
    actor P as Person in a terminal
    participant F as Configuration of the harness
    participant A as Adapter
    participant C as Harness CLI
    participant API as api
    P->>F: claude mcp add, claude mcp login
    API->>A: turn.start with servers (platform names, enabled digests)
    A->>F: reads user, local and repository scope
    A->>A: platform first, repository only if enabled
    A->>C: one file with what is left, strict
    C-->>A: state of each server
    A-->>API: servers.reported, when something changed
    API-->>API: servers.changed in the conversation
```

- `cli/machine-servers.ts` decides what is used, `own-servers.ts` of each adapter knows the files and commands of its CLI. Codex has a folder for terminals and another for turns; `codex/connectors.ts` copies sign-ins between them. An adapter without `ownServers` has none of this.
- The runtime gives `shellEnv` of the adapter to terminals, SSH and editors. What was decided and last reported is in `yoke-servers.json` in the home of the harness.
- The panel asks the machine through `workspace.request` (`servers`, `remove_server`), from version 3 of it on. Without an answer it shows the last report.

## Connectors of a harness

[0053](decisions/0053-mcp-servers-of-the-harness.md) also has connectors that the vendor's program connects to, for servers that do not admit the gateway.

```mermaid
sequenceDiagram
    actor P as Person in the web app
    participant API as api
    participant S as sign-in service
    participant M as Runtime and harness
    participant U as MCP server
    P->>API: sign in
    API->>S: start
    S->>U: the vendor's program registers itself
    S-->>P: address to open
    P->>API: the address where the browser ended
    API->>S: finish
    S-->>API: entry of this server, stored encrypted
    API->>M: turn.start with the entry, without its refresh token
    M->>U: calls, after the rules and the questions
    M->>API: connector.request, when the access ends or is refused (Antigravity: only before a turn)
    API->>S: renew, one at a time
    API-->>M: a new access
```

- `harness-access.ts` in the api reads and renews a sign-in, `harness-connectors.ts` has what a turn gets, `harness-sign-in-store.ts` what is stored and ended. `connector_harness_sign_ins` has the lease and the version.
- An adapter with `serverSignIns` can do all of this. It knows the form of the entry; the api and the sign-in service do not.
- The sign-in service reaches public addresses only, through a proxy of its own that the vendor's program has to use. `YOKE_ALLOW_PRIVATE_CONNECTORS` lifts that.
- A runtime says `connectors: true` in its `hello`. Sessions whose machine has an older one go without these connectors, and say so.
- `access/command.ts` runs a command on a machine for the api. Only keeping a sign-in uses it.

## Connector gateway

One MCP endpoint per session: `https://gateway/mcp/v1/sessions/<sessionId>?token=<per-turn token>` ([ADR 0015](decisions/0015-gateway-token-and-stdio-placement.md)). The harness is configured with that URL and nothing else.

- **Catalogue.** `tools/list` returns the union of tools from every connector the session's user may use in the active organization, namespaced `connector__tool` so duplicate names stay distinct.
- **Per call:** resolve token to session, load policy, decide `allow | deny | ask`. The rule counts in every permission mode; `plan` also refuses what is not marked as reading. A tool that the owner allowed for the session runs, unless it is locked ([0022](decisions/0022-auto-by-default.md)). `ask` creates an approval row and waits (bounded) for the user's answer. Then resolve the user's upstream credential through the secret store, forward, audit.
- **Stdio connectors** run on the gateway, as child processes with a minimal environment, where the installation allows them (`YOKE_ALLOW_STDIO_CONNECTORS`). They never run in the machine ([ADR 0015](decisions/0015-gateway-token-and-stdio-placement.md)). The servers that a plugin brings are something else: they run [on the machine](#plugins-of-a-turn).
- **OAuth connectors** ([ADR 0016](decisions/0016-oauth-for-connectors.md)): the api signs people in, the gateway sends the access token and renews it.
- **Revocation** takes effect on the next call because every call re-reads grants.
- **Protocol versions.** The gateway speaks MCP `2025-11-25` and earlier, which begin with `initialize`. Claude Code (2.1.358) first asks with `server/discover` whether a server speaks `2026-07-28`, which has no handshake. The gateway answers `400 Bad Request`, as both revisions demand, and the client then sends `initialize`. So **one 400 at the start of each turn of Claude Code is normal**; the gateway logs the reason next to it as `MCP request refused`. The error code must stay outside the ones `2026-07-28` defines (`-32020` to `-32022`): they mark a server of that protocol, which a client need not try the older way. Codex (0.179.0) begins with `initialize` and sees no refusal.

The gateway never sends an upstream secret to a harness, and audit rows never contain one.

### Signing in with OAuth

```mermaid
sequenceDiagram
    actor U as User's browser
    participant A as api
    participant DB as PostgreSQL
    participant C as Connector (MCP server)
    participant S as Its authorization server
    participant G as gateway

    U->>A: POST …/connectors/:id/oauth/start
    A->>C: request without a token
    C-->>A: 401, where its metadata is
    A->>C: protected resource metadata
    A->>S: server metadata, and registration if there is no client
    A->>DB: hash of the state, bound to user and connector
    A-->>U: authorizationUrl (state, PKCE challenge, resource)
    U->>S: signs in and agrees
    S-->>U: back to /oauth/connectors/callback with code, state, iss
    U->>A: callback, with the product's own cookie
    A->>DB: claim the state (once)
    A->>S: code and PKCE verifier
    S-->>A: access and refresh token
    A->>DB: grant in the secret store, audit
    A-->>U: back to the connector's page with the result

    G->>C: tool call with the access token
    C-->>G: 401, it has ended
    G->>DB: lock the credential, compare its version
    G->>S: refresh token
    S-->>G: new tokens
    G->>DB: store them, unlock
    G->>C: the same call, once more
```

## Worker loops

| Loop | Trigger | Does |
| --- | --- | --- |
| Jobs | new row in `jobs` (`NOTIFY`) or poll | `turn.dispatch` (make sure the session has a running machine), `session.wake` (the same without a message), `vm.continue_provision`, `vm.start_runtime` (bootstrap a machine that was created or resumed), `vm.boot_timeout`, `vm.rearm_backstop` (the provider's own timer), `vm.networks` (private networks), `vm.pause`, `vm.destroy` |
| Deliveries | the same | `event.deliver`: sends events to subscribers with retry and backoff, in a lane of its own |
| Clock, approvals | every 15 s | finds sessions past idle or lifetime deadline, enqueues pause or destroy; gives up running machines whose runtime went silent; expires approvals |
| Reconciler | every 60 s and at start | compares `session_vms` with provider `list`; adopts, repairs or destroys; finishes pending teardowns; cleans up after deleted provider profiles |
| Uploads | every hour | deletes images that no message was sent with within a day |
| Partitions, purge, secrets | every day | makes the next monthly partitions; forgets deliveries after 30 days; moves secrets to the current key |

Job keys are the machine ID, except `turn.dispatch`, which is keyed by turn, and `vm.start_runtime`, which is keyed by the token of the runtime it starts. `vm.destroy` and `vm.boot_timeout` never give up; the others stop after six attempts and clean up. Waiting on another transition (for example a machine still `destroying`) defers the job without using an attempt. All loops but the first two take a PostgreSQL advisory lock, so several workers never run the same loop at once.

Every job is idempotent and keyed. A worker that dies mid-job leaves a lease that expires; another worker repeats the job safely. A worker that is stopped hands its jobs back at once.
