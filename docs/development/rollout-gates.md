# Rollout gates

Before anybody outside the team uses an installation, five things have to be true. Each is a set of claims, and each claim has a test that tries to make it false. The tests are part of the normal check gate.

To run only these:

```sh
podman compose run --rm --build gate pnpm test:gates          # all five
podman compose run --rm --build -e YOKE_GATE_REPORT=1 gate pnpm test:gates    # and print what was measured
podman compose run --rm --build gate pnpm exec vitest run --config vitest.integration.config.ts <words>    # one gate
```

`<words>` are parts of file names, from the last column. `YOKE_GATE_ROUNDS` repeats the parallel starts of gate 4 more often than 10 times, for a longer soak.

| Gate | Tests | `<words>` | Last result |
| --- | --- | --- | --- |
| 1 Tenant isolation | `apps/{api,gateway,worker}/src/gates/tenancy.gate…`, `packages/db/src/definer-functions.gate…`, `packages/db/src/{tenancy,schema}…` | `tenancy definer-functions schema.integration` | passed, 2026-12-29 |
| 2 Secret handling | `apps/worker/src/gates/secrets.gate…`, `packages/secrets/src/store…`, `apps/api/src/runtime/{secrets,git}…` | `gates/secrets secrets/src/store runtime/secrets runtime/git` | passed, 2026-12-29 |
| 3 Access revocation | `apps/{api,gateway}/src/gates/revocation.gate…`, `apps/api/src/access/access…` ("the cut"), `apps/api/src/stream/events…` | `revocation access.integration stream/events` | passed, 2026-12-29 |
| 4 Budget enforcement | `apps/{api,worker}/src/gates/budget.gate…`, `apps/worker/src/usage…` | `budget usage` | passed, 2026-12-29 |
| 5 Orphan cleanup | `apps/worker/src/gates/cleanup.gate…`, `apps/worker/src/{clocks,reconciler,worker}…` | `cleanup clocks reconciler worker/src/worker` | passed, 2026-12-29 |

All of it ran with the fake harness, the local provider (and a stand-in for Daytona's API in gate 2), and PostgreSQL in a container. A result on one provider says nothing about another.

## 1 · Tenant isolation

| Claim | Proven by |
| --- | --- |
| Every tenant table forces row-level security and has a policy; rows of A are invisible to B and cannot be written by B | `schema`, `tenancy` in `packages/db` read the list of tables from the database, so a new table without a case fails |
| Every `security definer` function returns what its comment says, with the data of a second organization present | `definer-functions.gate`: the list comes from the database, so a new function without a case fails |
| A member of B who knows the IDs gets 404 on every route of A, and changes nothing | `tenancy.gate` in the api: the list comes from Fastify's routes, so a new route without a case fails. Tried by path, by body and with an API token, also over MCP, webhooks, OAuth sign-ins, event streams and terminal tickets |
| A session's gateway token reaches only its own organization's connectors and credentials | `tenancy.gate` in the gateway |
| A job whose organization is not that of its row does nothing | `tenancy.gate` in the worker, for every kind of job |

## 2 · Secret handling

One run stores a harness credential, connector credentials (shared and personal), a webhook's signing secret, API tokens, a provider credential, a bound secret source, a personal git token, the secret of a GitHub App and a sign-in to a connector of a harness, and uses them in full sessions with a terminal and a page of a port.

| Claim | Proven by |
| --- | --- |
| No table, event, audit entry, job, stored answer or delivery contains a secret, plain or as base64, base64url, hex, URL-encoded or JSON-escaped. Only the ciphertext in `secrets` is left out | `secrets.gate`, over every column of every table |
| No log of api, worker, gateway, runtime or sign-in service does either | the same |
| No GET of the OpenAPI document answers with one, whoever asks | the same, as an owner |
| A refused request does not repeat the secret it contained | the same |
| After a rotation of the key-encryption key everything is readable without the old key | the same |

## 3 · Access revocation

Bound: 2 seconds from the request that revokes to the effect. For terminals and ports 1.5 seconds. Measured on a laptop on 2026-12-29:

| Revoked | Effects | Slowest |
| --- | --- | --- |
| A member | Their sessions end. Their event streams, their agent's stream, their requests, API tokens and tool calls are refused | 78 ms |
| Admin to member | Streams and requests for other people's sessions | 124 ms |
| Member to viewer | Messages, the agent's stream, tool calls | 53 ms |
| A service token | Its sessions end; streams, requests, tool calls | 39 ms |
| A personal token | Requests, streams | 18 ms |
| A web session | Requests, streams | 18 ms |
| A connector, or its credential | The next tool call in a running session | 63 ms |
| A tool that was allowed for a session, by a lock or a changed rule | The next call asks again, in the mode `auto` too | not measured; asserted below 2 s |
| A harness account | The next session or turn with it | 27 ms |
| A provider profile | The next session on it | 21 ms |
| API tokens turned off, a harness turned off, by a locked setting | Requests, streams; messages and new sessions | 52 ms |
| A connection: taken out of the session, changed, disabled | Its values on the whole machine, for shells that are open too | not measured; asserted below 2 s |
| Member to viewer, `secrets.availability` set to `turn` | All values of connections outside of turns | not measured; asserted below 2 s |
| A GitHub account, or `git.machineToken` | `GITHUB_TOKEN` on the whole machine | not measured; asserted below 2 s |
| Any of these, with an open terminal | The connection is cut | below 1.5 s, asserted |

A turn that already runs keeps its harness login or its machine when only the account or the profile is revoked; that is the design. End the session to stop it.

The services tell each other over a PostgreSQL notification. When it is lost, open streams are checked every 5 seconds: measured 5.0 s, asserted below 7 s. Requests and tool calls never depend on it.

## 4 · Budget enforcement

| Claim | Proven by |
| --- | --- |
| At a quota, parallel starts let in exactly as many as there are places | `budget.gate` in the api: 10 rounds of 12 parallel starts for the quota per organization and per user, and 10 rounds of 6 first messages at a quota of 2. Exact each time |
| The machine-hours budget stops new sessions and new machines for paused ones, from the web app, an API token, a webhook and MCP; a larger budget lets them start | `budget.gate` in the api and the worker |
| A usage record ends with its machine, also when a worker died in between | `usage` in the worker |
| The budgets for money stop turns with API keys, however many are sent at once and also those that were accepted before | `budgets for money` in `token-usage` in the api; not part of `pnpm test:gates` |

The budget does not stop a machine that is running. It ends at its own deadlines.

## 5 · Orphan cleanup

`packages/testing/src/faults.ts` wraps the compute adapter and makes chosen calls fail, hang, happen twice, or succeed without an answer. "Killed" means that the worker stopped at that point and another one goes on. Times are of the platform's clock, with a boot timeout of 60 s, a grace period of 30 s and an alert after 300 s.

| Injected failure | Observed outcome |
| --- | --- |
| Killed while provisioning, before or after `create` | One machine runs after 30 s |
| Killed while provisioning, before `bootstrap` | Given up at the boot timeout; a second machine runs after 70 s |
| Killed while provisioning, after `bootstrap` or before recording it | The machine runs, no delay |
| Killed while pausing (memory or disk), before or after `pause` | Paused after 60 s |
| Killed while resuming with memory, before `resume` | Given up at the boot timeout; a new machine runs after 70 s |
| Killed while resuming with memory, after `resume` | Runs, no delay |
| Killed while resuming from disk, before or after `resume` | Given up at the boot timeout; a new machine runs after 70 s |
| Killed while resuming from disk, before `bootstrap` | The same machine runs after 60 s |
| Killed while destroying, before or after `destroy` or the check | Gone after 60 s |
| Killed after any of these, before recording it | No delay, nothing twice |
| `create` worked, its answer was lost | The same machine is found by its key and used after 10 s; 2 calls, 1 machine |
| Every answer of `create` is lost | Given up and destroyed after 170 s; the turn fails with the reason |
| `create`, `bootstrap`, `pause` or `destroy` happens twice | One machine, as usual |
| `destroy` fails for 410 s | 7 attempts, reported once after 310 s, gone 230 s after the provider recovered |
| `destroy` is accepted without effect, twice | Stays `destroying`; gone after 20 s |
| A machine with our tag that no row knows | Destroyed after the grace period of 30 s and not before; machines of others are not touched |
| The provider lost a machine that was booting, running or paused | `machine_lost`, after 30 s when booting, otherwise at the next look |
| `get` and `list` do not answer for 40 s | Nothing is given up or destroyed |
| 3 workers take the same job at once | `create`, `bootstrap`, `pause`, `resume` and `destroy` are each called once |
| Two workers do the same job because the lease of one ran out | The effect happens once |

## Known limits

- A machine left in a location that only an older version of a provider profile names may not be found as an orphan until the profile is deleted.
- Without a valid provider credential nothing can be destroyed. It is reported after `YOKE_CLEANUP_ALERT_SECONDS`, once per worker process, and ends when the credential works again.
- After a long failure the next attempt to destroy may come up to 10 minutes after the provider recovered.
- `webhook_signatures.delivery_id` and `event_deliveries.redelivery_of` refer to a row by its ID alone. Row-level security keeps other organizations out, the foreign key does not.
