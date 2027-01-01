# Operations

## Health

| Service | `GET /healthz` | `GET /readyz` |
| --- | --- | --- |
| api, gateway | 200 while the process answers. Restart it when it does not | 503 while the database cannot be reached. Send it no requests, but do not restart it |
| worker | 503 when one of its loops has not succeeded for three intervals, and at least 15 seconds. The answer names the loop and its last success | none |

A worker that is not healthy because the database is gone recovers by itself.

## Metrics

`GET /metrics` on the port of the api (8080), the gateway and the worker (its health port), in the Prometheus text format. The `web` image does not forward it.

Who may read them:

- With `YOKE_METRICS_TOKEN` set, at least 16 characters: whoever sends it as `Authorization: Bearer …`.
- Without it: only requests from the same host, and none that a proxy passed on. In a container that means from inside the container. To scrape from elsewhere, set the token.

Everything else gets 401. No label names an organization, a person, a session or a connector.

| Metric | Of | Labels |
| --- | --- | --- |
| `yoke_http_request_duration_seconds` | api | `method`, `route`, `status`; no event streams |
| `yoke_api_errors_total` | api | `code`: also what a limit refused, `rate_limited`, `quota_exceeded`, `budget_exceeded` |
| `yoke_runtime_connections` | api | |
| `yoke_access_delay_seconds` | api | `part`: round trips of open terminals and desktops to the `browser` and to the `machine`, and what the machine takes to `answer`. The same as percentiles for each connection is in the log line `how long the way of an access connection was` |
| `yoke_turn_duration_seconds` | api | `harness`, `outcome` |
| `yoke_turns_given_up_total` | api, worker | |
| `yoke_approval_wait_seconds` | api, worker | `outcome`: `allowed`, `denied` (api), `expired` (worker) |
| `yoke_gateway_call_duration_seconds` | gateway | `outcome`: `ok`, `tool_error`, `failed`, `refused`, `declined`, `expired`, `cancelled`, `internal_error` |
| `yoke_job_duration_seconds` | worker | `kind`, `outcome`: `done`, `defer`, `failed`, `given_up`, `lease_lost` |
| `yoke_machines_ended_total` | worker, api | `reason`; the api counts only `moved` |
| `yoke_event_delivery_attempts_total` | worker | `outcome`: `delivered`, `failed`, `given_up` |
| `yoke_reconciler_actions_total` | worker | `action`: `orphan_destroyed`, `machine_lost`, `usage_closed` |
| `yoke_reconciler_errors_total`, `yoke_cleanup_alerts_total` | worker | |
| `yoke_loop_ok` | worker | `loop` |
| `yoke_sessions` | worker | `status` |
| `yoke_machines` | worker | `status`, `provider` |
| `yoke_jobs` | worker | `kind`, `state`: `waiting` (due), `running`, `later` |
| `yoke_job_oldest_waiting_seconds` | worker | `kind` |
| `yoke_measurements_ok` | worker | 0 when the four above could not be read |

Every service also has the usual metrics of its process (`process_*`, `nodejs_*`). The four of the worker that count rows come from the database, so each worker reports the same: use `max()`, not `sum()`. The others are per process: use `sum()`.

Counters are kept in the process and start at 0 with it. One that was never raised has no series yet.

## What to alert on

These are starting points. No alert rules are shipped, and the numbers have not been tried on a real load.

| Alert | When | What to do |
| --- | --- | --- |
| Jobs are stuck | `max by (kind) (yoke_job_oldest_waiting_seconds) > 120`, or `yoke_loop_ok == 0` for 2 minutes | Is a worker running, and does it reach the database? Its log names the job and the error |
| Jobs are given up | `increase(yoke_job_duration_seconds_count{outcome="given_up"}[15m]) > 0` | Search the worker's log for `job` and the kind |
| Machines stay and cost money | `increase(yoke_cleanup_alerts_total[15m]) > 0` | The log and the audit trail name the machine. Look at the provider and at its credential. Each worker reports a machine once |
| Orphans | `increase(yoke_reconciler_actions_total{action="orphan_destroyed"}[1h]) > 0` | One can happen when a worker dies. More need a look at the log |
| Runtimes go silent | `increase(yoke_machines_ended_total{reason=~"runtime_lost\|machine_lost\|boot_timeout"}[15m]) > 3` | Can machines reach `YOKE_CONTROL_PLANE_URL`? Does the provider have an outage? |
| Machines are not connected | `sum(yoke_runtime_connections)` far below `max(yoke_machines{status="running"})` for 5 minutes | The same |
| Deliveries fail | `increase(yoke_event_delivery_attempts_total{outcome="given_up"}[1h]) > 0` | The subscription shows its deliveries and can send them again |
| Budget or quota reached | `increase(yoke_api_errors_total{code=~"budget_exceeded\|quota_exceeded"}[15m]) > 0` | The audit log says which organization. Raise the limit or tell them |
| Internal errors | `increase(yoke_api_errors_total{code="internal"}[5m]) > 0` | Search the api's log for `request failed` |

## Following a session

Logs are JSON, one object a line. The same thing has the same name in every service:

| Field | Meaning |
| --- | --- |
| `requestId` | The request to the api. Also in the answer's `x-request-id`. A turn remembers the request that asked for it, so its job, its machine and its tool calls log it too. The gateway's own requests are `reqId` |
| `organizationId`, `sessionId`, `turnId`, `machineId` | Where known |
| `job`, `kind`, `attempt` | Everything the worker logs during a job |

To find out what became of a message:

1. Take `x-request-id` from the answer to the request, or `request_id` of the row in `turns`.
2. Search all logs for it. In order: `request completed` (api), `job ended` with `turn.dispatch` (worker), `runtime started` if it needed a machine (worker, in the job `vm.start_runtime`), `turn sent to the machine` (api), `turn ended` (runtime), and `connector called` for each tool (gateway).
3. The first of these that is missing tells which service to look at. Search its log for the `sessionId`.

The runtime's log is on the machine and goes away with it. The audit log (**Audit** in the web app) keeps who did what, also after the logs are gone.
