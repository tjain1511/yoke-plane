# Session lifecycle

A **session** is a durable conversation owned by one user in one organization and project. A **machine** (VM) is disposable compute attached to a session for a while. A session outlives its machines. Each replacement machine is a new **generation**.

## Three state machines

```mermaid
stateDiagram-v2
    direction LR
    state "Session" as S {
        [*] --> open
        open --> archived: user ends or archives it
        archived --> open: user reopens
        open --> deleting: user deletes it
        archived --> deleting: user deletes it
        deleting --> deleted: no machine is left
        deleted --> [*]
    }
```

`deleting` and `deleted` are never shown: every read answers as if the session did not exist ([Deleting a session](#deleting-a-session)). There is no retention rule yet that deletes by itself.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> requested: session needs compute
    requested --> provisioning: worker claims job
    provisioning --> booting: provider reports machine
    booting --> running: runtime connected
    running --> pausing: idle deadline, or a person pauses it
    pausing --> paused
    paused --> resuming: message, or a person wakes it
    resuming --> running: runtime connected
    running --> destroying: lifetime deadline / user ends / policy
    paused --> destroying: lifetime deadline
    running --> destroying: session moves to another provider
    paused --> destroying: session moves to another provider
    provisioning --> failed: provider rejects
    booting --> destroying: boot timeout
    destroying --> destroyed: provider confirms nothing left
    failed --> [*]
    destroyed --> [*]
```

```mermaid
stateDiagram-v2
    direction LR
    [*] --> queued
    queued --> dispatched: runtime acknowledged
    dispatched --> running: first event
    running --> awaiting_approval: approval.required
    awaiting_approval --> running: resolved
    running --> completed
    running --> failed
    running --> interrupted: user / expiry
    queued --> cancelled: session ended first
    queued --> joined: answered in a turn that is open
```

A turn stays `running` while subagents or background commands run, also after the agent has answered (`turns.waiting_since`), so its machine is not idle. It ends when they do, or when somebody stops it. A message that is sent meanwhile goes into the same turn and ends nothing: its own turn becomes `joined` ([0051](decisions/0051-background-work.md)). An activity goes from `running` to `completed`, `failed` or `cancelled`, may be started again by its harness, and never outlives its turn: what still runs is ended with it, as `machine_ended` when the platform took the machine away ([0031](decisions/0031-activities-next-to-the-agent.md)).

The transitions live in `packages/domain` as pure functions (`next(state, event) → state | error`). Services call them and persist the result; no service changes a status column directly.

## Two clocks

Both are computed from values the platform records. Provider timers are ignored except as a backstop.

- **Lifetime deadline** = `machine.created_at` plus the setting `session.maxLifetimeSeconds`. Fixed when the machine is requested, from the effective settings at that moment. Nothing extends it: not activity, not resume. When it passes the machine is destroyed whether running or paused.
- **Idle deadline** = `last_activity_at` plus the setting `session.idleTimeoutSeconds`. `last_activity_at` moves on a user message, on an approval answer, on an authorised interactive reconnect, and on every runtime heartbeat that reports `working: true`. A passive connection or keepalive does not move it, with one exception: a desktop that its owner has open and still uses now and then ([ADR 0040](decisions/0040-desktop-of-a-machine.md)). No provider's own timer follows this rule.

The clock loop runs a single indexed query for machines whose deadline has passed and enqueues one keyed job per machine, so several workers cannot double-act.

Provider backstop: when creating or resuming, the adapter sets the provider's own timeout to the remaining lifetime plus five minutes where the provider has one, so a machine cannot outlive a dead control plane by much. Where the provider ceiling is below the product lifetime (Daytona: 24 hours per timeout) the controller re-arms it before it fires.

**Resume without memory.** Where the provider's pause keeps only the disk (`capabilities.pause` is `disk`, as on EC2), the processes are gone after a resume. The worker then asks for a new runtime (below); that is decided under the session lock, so a repeated or concurrent job does not ask for a second one. `resuming` becomes `running` only when the runtime says hello. The tokens of the runtime that ended with the pause stay valid until the new one is presented. A start that fails counts as a failed boot: the machine is destroyed, the turn stays queued and the next machine gets the history replayed.

**Starting a runtime, also after an interruption.** The transaction that records a created or resumed machine also writes the hash of the runtime's first token and the job `vm.start_runtime`, whose key is the ID of that token. The token is derived from this ID and the key-encryption key (`packages/secrets/src/derived-token.ts`) and stored nowhere. When a worker dies or is replaced in the middle, the next one repeats the job with the same token: `bootstrap` installs what is missing, and leaves a runtime with this token alone if it runs already, on every provider. So there is one machine and one runtime. The job does nothing once the runtime has connected or the machine was given up. The boot timeout counts from the first try and stays the backstop.

A worker that is asked to stop claims nothing more, gives its jobs five seconds, and then hands back those that are not done, so another worker takes them at once. After a crash they wait for the end of the lease (`YOKE_JOB_LEASE_SECONDS`, 60).

## Sending a message

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as api
    participant D as PostgreSQL
    participant W as worker
    participant C as compute adapter
    participant R as runtime
    B->>A: POST /sessions/:id/messages (Idempotency-Key)
    A->>D: tx: insert message(seq n), insert turn(queued), insert job(turn.dispatch), touch activity
    A-->>B: 202 { messageId, turnId }
    D-->>W: NOTIFY jobs
    W->>D: claim job (SKIP LOCKED, lease)
    alt no running machine
        W->>D: insert session_vm(generation g, requested), job(vm.continue_provision)
        W->>C: create(machineKey)
        W->>D: session_vm → booting, hash of the token, job(vm.start_runtime)
        W->>C: bootstrap(token)
        R->>A: connect(token)
        A->>D: session_vm → running
    end
    W->>D: NOTIFY session:<id> turn.start
    A->>R: turn.start (history to restore if generation changed, policy, per-turn secrets)
    R-->>A: events…
    A->>D: insert events (idempotent on turn, seq)
    A-->>B: SSE events
    R-->>A: turn.completed
    A->>D: turn → completed, touch activity
```

The turn is stored with the model, reasoning effort and permission mode that the session has at that moment, checked against the settings. A later change is for later turns.

Step 2 is one transaction: a message is never stored without its turn and job, and a retried request with the same idempotency key returns the original result without a second turn.

A message can have images. They are uploaded before, and step 2 also ties them to the message in the same transaction. The runtime fetches them when the turn starts and deletes its files when the turn ends ([components.md](components.md#images-of-a-turn)). They stay in the conversation as long as the message does, also in an archived session.

## Replacing a machine

When a message arrives for a session whose last machine was destroyed:

1. A new `session_vms` row is created with `generation + 1`. Nothing from the old machine is restored: no disk, snapshot, browser state, credential or harness session files.
2. A fresh authorisation check runs: membership, role, project access, connector grants, budget.
3. `turn.start` carries a **restore context**: the retained messages rendered as text. While they fit into `restore.budgetChars` (100,000 characters), all of them; otherwise the newest that fit, the count of those omitted, and before them a **pinned summary** of the omitted ones. The harness starts a new internal session and continues from that context.
4. The harness's new internal session ID is recorded against the generation. The platform session ID does not change.

Measured with all three harnesses on all three providers: this works, and a newest-first cut loses early facts. That was before the summary existed.

**The pinned summary** ([0019](decisions/0019-extractive-restore-summary.md)) is an extract made by `packages/domain/src/restore.ts`, not by a model: the first request at some length, the first line of each later request that was omitted, and the names of the tools that its turn used, without arguments. Answers and results are not in it, and it says so. It is made from the stored messages and events when the turn is sent, so nothing else is stored, and it always covers exactly what was omitted. If the requests do not fit, the oldest after the first are left out and their number is said.

- `restore.summaryChars` (8,000) is its limit. It comes out of `restore.budgetChars` and never takes more than half of it; 0 turns the summary off, and only the newest messages and the count remain. Headings and the names of the roles are not counted in either.
- Both settings go down to the user, can be locked and capped, and count from the next replacement of a machine.
- The agent is always told how much was left out, so it says "unknown" instead of guessing.
- Images are not given to the new machine. The text says that a message had some, and their names.

## Waking a machine without a message

`POST …/sessions/:id/machine/wake` with `{ startNew }` gives a session a running machine for its terminal, desktop, ports and files ([0050](decisions/0050-machines-without-messages.md)). Whoever may send messages to the session may do it, and no harness account is needed.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as api
    participant D as PostgreSQL
    participant W as worker
    participant P as provider
    B->>A: POST …/machine/wake (Idempotency-Key)
    alt paused, or on its way to it
        A->>D: tx: touch activity, job(session.wake), audit machine.wake
        W->>D: machine → resuming, boot timeout
        W->>P: resume
    else gone, without startNew
        A-->>B: 409 machine_gone
        B->>B: says that the files are gone, and asks
    else gone, with startNew
        A->>D: tx: touch activity, job(session.wake, startAfter: generation), audit machine.start
        W->>D: new generation → requested
        W->>P: create
    end
    A->>D: runtime connected: running, idle deadline from now
    D-->>B: machine.status at every step
```

- A running machine, or one on its way, needs nothing: the request only counts as activity.
- The worker decides again under the lock of the session. A message at the same moment leads to one wake, and a pause that has begun is waited for.
- A new machine is empty. Repositories are cloned, and the conversation is restored, with the next message.
- If it does not come up, it is destroyed after the boot timeout as any other, and not tried again by itself.

`POST …/sessions/:id/machine/pause` pauses a running machine now. It is refused while a turn is queued or anything runs (`session_busy`), and where the provider cannot pause (`not_supported_by_machine`).

Before the provider is asked to pause, the runtime takes the values of the session off the machine, because the provider may write its memory to a disk. The worker waits up to five seconds for that. After a wake they are given again ([0057](decisions/0057-values-on-the-whole-machine.md)).

| Provider | Pause keeps | What can be done later |
| --- | --- | --- |
| Local, Daytona | Memory and disk | Wake |
| AWS EC2 | Disk | Wake; programs start again |
| Railway | Nothing: an idle machine is destroyed | Only start a new one |

## Clearing the conversation

`POST …/sessions/:id/clear` lets the agent start over on the same machine. Files, repositories, connections, skills and plugins stay. In one transaction `sessions.cleared_through_seq` becomes the `seq` of the last message, the machine forgets the ID of the harness's conversation, and `session.cleared` goes to the stream. The next turn starts a new conversation of the harness, and a later machine is only told of messages after that line. Nothing is deleted. It is refused while a turn is queued or running, and does nothing when nothing was said since the last time.

## Compacting the conversation

A message that is `/compact`, with or without words after it, is a turn like any other, and the adapter turns it into what its harness documents ([the three ways](../../packages/harness-adapters/README.md#compacting)). Each harness also does it by itself in the middle of a turn when the context of its model is full. Both send `conversation.compacted` with `trigger`, `summary`, `tokensBefore` and `tokensAfter`; the last three are null where the harness does not say. The harness keeps its conversation and its ID, so the next turn resumes it as before. The messages in the database stay, and a later machine is told of them as if nothing had happened.

- The API refuses what the harness has no way for with 422 `compaction_not_supported`, so that no model reads the command as words. `compaction` in `GET …/harness-models` says what each can do.
- It never joins a running turn, and no message joins the turn that compacts. A message that waits behind it can still go to an agent that only has background work left.
- The turn gets no note about the machine, no restored history and nothing of plugins. They wait for the next message.

## Deleting a session

`DELETE …/sessions/:id` and `POST …/sessions/delete` are for the owner and for admins ([decision 0056](decisions/0056-deleting-sessions.md)). One transaction moves the session to `deleting`, tells subscribers `session.ended` if it was open, closes its streams and its access, and adds the job `session.delete`, whose key is the session. The job then:

1. Moves every machine that is not gone to `destroying`, also one that the session gave up, and ends its turns. `vm.destroy` takes each from there.
2. Waits while a machine is left, and looks again after 2 to 60 seconds. It never gives up.
3. Deletes the content and empties the rows that stay, in one transaction, and moves the session to `deleted`.

Whatever arrives late is refused: a runtime is sent away, and no event or message can be added to a session that is `deleted`. The reconciler adds the job again for a session that is `deleting` without one. `GET …/session-deletions` says how many wait, and how many for more than ten minutes.

## Moving to another provider

`POST …/sessions/:id/move` with `{ providerProfileId }` changes where the machines of a session come from. Whoever may send messages to the session may move it. **Only the conversation moves.** Files on the old machine are lost unless they were pushed somewhere, a long conversation comes back as the extract described above, and what the harness kept for itself about the conversation stays behind: the next machine starts a new harness session, as after any replacement. The [repositories](#the-repositories-of-a-session) of a session are cloned again, as on every next machine.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as api
    participant D as PostgreSQL
    participant W as worker
    participant O as old provider
    participant N as new provider
    B->>A: POST /sessions/:id/move
    A->>D: tx: machine → destroying (superseded), session → new profile, job(vm.destroy, moved), session.moved, audit
    A-->>B: 202 session
    W->>O: destroy, until nothing is listed under the key
    W->>D: machine → destroyed
    Note over B,N: Nothing runs, and nothing is paid for, until the next message
    B->>A: POST /sessions/:id/messages
    W->>D: insert session_vm(generation + 1) at the new profile
    W->>N: create → bootstrap, turn.start with the restore context
```

- **It is lazy.** The new machine is started by the next message, on the path of [Replacing a machine](#replacing-a-machine). A move that nobody follows up costs nothing, and there is no second way to start a machine. The price is that a provider that has no room says so with the next message and not with the move.
- **When it is refused:** `planMove` in `packages/domain` refuses an archived session, a session with a turn that is not over (`session_busy`: stop it or wait) and the profile that the session has already. The new profile must pass what a new session must pass: visible in the organization and the project, enabled, able to run the harness, isolated enough, allowed by `provider.allowedProfileIds`. Quotas and the budget must leave room for a machine.
- **The old machine is given up in the same transaction** that points the session at the new profile. `superseded_at` says so. From then on no turn can reach it and none waits for it, so an old provider that does not answer cannot hold up the session. The row stays `destroying`, the job and the reconciler keep at it with the credentials of the old profile version, and it raises the usual alert when it takes too long.
- **Once only.** The route needs an `Idempotency-Key`. A second move to the same place under another key is refused and changes nothing.
- **History:** each `session_vms` row keeps the profile version that it was made with. Usage counts machine time by machine, and turns by the machine that they ran on.

## The repositories of a session

A session can have up to ten ([ADR 0025](decisions/0025-git-credentials-on-demand.md), [0036](decisions/0036-several-repositories.md)). Each is cloned by the runtime as the first part of a turn, whenever the machine does not have it yet. One that is added to a running machine is cloned at once ([components.md](components.md#credentials-for-git)).

1. `turn.start` carries what to clone and where the session was, without a credential.
2. The runtime clones into a directory of its own below the working directory, tells how it goes (`repository.cloning`, `repository.cloned` or `repository.clone_failed`), and then starts the harness there. A clone that was cut off is removed and started again.
3. When a clone fails, the turn fails with the reason, the machine stays, and the next message tries again.
4. After each turn the runtime reports the branch and commit if they changed, and the api stores them.
5. **On the next machine** it is cloned again at the stored branch, or commit if there was no branch. If the host does not have it, because it was never pushed, what was asked for first is used, with the branch of the session made again from there, and the event names what is missing. Uncommitted changes and commits that were not pushed are lost with the machine; the event says `replaced`, and the transcript says it in words.

A pause and a resume keep the files, so nothing is cloned again.

### From a change to a pull request

A session with a git account gets a branch of its own after the clone, and the way to a pull request does not need the agent ([ADR 0026](decisions/0026-from-a-repository-to-a-pull-request.md)):

```mermaid
sequenceDiagram
    participant P as Person
    participant A as api
    participant DB as PostgreSQL
    participant R as runtime
    participant X as git host

    R->>A: the turn ended; repository.changes (files, commits, ahead, behind)
    A->>DB: the last report, event with the counts
    P->>A: commit, or push
    A->>DB: owner? no turn? machine runs? then an operation
    A-->>P: 202, poll the operation
    A->>R: repository.request, once
    R->>R: git commit, on the session's branch only
    R->>X: git push, with a credential asked for as always
    R->>A: repository.result with the changes afterwards
    A->>DB: outcome, report, event, audit entry
    P->>A: open a pull request
    A->>DB: claim it, for a minute
    A->>X: open it, with the person's account
    A->>DB: number, address, state; event, audit entry
```

- An operation is sent once. Without an answer in time it counts as `timed_out`, and what it asked for may have happened.
- Commits and pushes are refused while a turn is queued or runs, on the base branch, and without a running machine. Nothing starts a machine for them.
- The state of the pull request is asked for when its session is opened by somebody who may change it, after each turn and after a push. After it was merged or closed, another one can be opened from the same session.

## Approvals

An approval is a row: who asked (session, turn, call), what for (connector, tool, arguments), policy that triggered it, state (`pending | allowed | denied | expired`), who answered and when.

- In the mode `auto` only tools of connectors ask, by their rules ([0022](decisions/0022-auto-by-default.md)). In `plan` there are few, since most of what would ask is refused.
- For a tool of a connector, "allow" can count for the rest of the session (`session_tool_grants`) or become the person's rule for the tool. Other calls of that tool that wait in the session get the same answer.
- Raised either by a harness adapter (a harness-native tool such as shell or file edit) or by the gateway (a connector tool under an `ask` policy).
- The dashboard shows pending approvals from the event stream. Answering is an authorised API call; viewers cannot answer.
- Unanswered approvals expire after `session.approvalTimeoutSeconds` and count as denied. A turn waiting on one is not idle.
- The answer travels back on the path the question came from: to the runtime for harness-native approvals, to the waiting gateway request for connector tools.

## Failure handling

| Failure | What happens |
| --- | --- |
| Provider call times out during create | The job retries with the same `machineKey`; the adapter's idempotency (or a tag lookup) returns the existing machine. |
| Worker dies mid-provision | The job lease expires; another worker repeats it. Intent was written first, so the reconciler can also adopt the machine. |
| Runtime never connects | Boot timeout moves the machine to `destroying`; the turn stays queued and a new generation is requested once, then the turn fails with a visible error. |
| Runtime disconnects mid-turn | The turn continues in the VM; events are spooled and replayed on reconnect. If the machine is gone, the turn is marked `failed` with reason `machine_lost`. |
| Runtime goes silent while its machine still runs | A running machine from which nothing was heard for `YOKE_RUNTIME_SILENCE_SECONDS` (60 s; heartbeats come every 5 s) is destroyed, and its unfinished turns fail with reason `runtime_lost`. The next message gets a new generation with restore context. Paused machines are exempt, and after a worker restart the time starts over. |
| Destroy times out | The row stays `destroying`; the reconciler keeps retrying and reports anything older than a threshold as an alert. A machine is `destroyed` only when the provider lists nothing under its key. |
| The old provider fails after a move | The session goes on at the new provider. The old machine stays `destroying` as above; it is never forgotten, and its end changes nothing for the newer machine. |
| The new provider refuses a machine after a move | The turn fails with what the provider said. The session stays at the new profile: send again, move on, or move back. |
| Provider lists a machine the database does not know | If it carries this platform's tag, the reconciler destroys it and records an audit entry. Untagged resources are never touched. |
| A provider profile is deleted while machines may be left | The reconciler searches with every configuration of the profile that ever passed validation. It revokes the credentials only after all searches succeeded, at least the grace period after the delete, with no orphan left and no unknown machine too young to judge. Until then the profile is `removing` and shows the last error. A turn that was queued meanwhile fails: its session has to move. |
| Browser disconnects | Nothing. Work continues; the stream resumes from the last event cursor. |
