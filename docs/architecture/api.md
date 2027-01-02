# API contracts

All payloads are defined once as zod schemas in `packages/contracts` and used by the api for validation, by web for types, and by tests. This document describes the shape; the schemas are authoritative.

## Conventions

- Base path `/api/v1`. JSON only. Timestamps are ISO 8601 UTC strings. IDs are UUID strings.
- **Auth:** browser requests use the `yoke_session` HTTP-only, `SameSite=Lax` cookie plus a CSRF header on unsafe methods. Programs use `Authorization: Bearer yk_<prefix>_<secret>` on the same routes, with no CSRF header. A request with a token never falls back to its cookie. A token works in one organization, is limited by its scopes and by the current role of its user, and is read again on every request and on open streams, so revocation is immediate.
- **Organization context:** every tenant route is under `/api/v1/orgs/:orgSlug/…`. The api resolves the slug, checks the caller's membership and role on every request, and sets the database tenancy context. A slug the caller cannot access returns 404, not 403, so organization names do not leak.
- **Errors** use one envelope: `{ "error": { "code": "session_not_found", "message": "…", "details": { … } } }` with a stable `code`. Validation errors list fields. Denials say which permission or setting blocked the request when the caller may know.
- **Idempotency:** unsafe requests accept `Idempotency-Key`. Session creation, message posting and moving a session require it. A repeat with the same key and body returns the stored response; the same key with a different body returns 409. Requests whose answer holds a secret shown once (tokens, webhooks, subscriptions, credentials) take no key, so the secret is never stored for replay. Webhooks use the sender's delivery ID instead.
- **Rate limits:** token buckets in PostgreSQL, shared by all replicas: per token, per organization for all its tokens, and per webhook. Above the limit the answer is 429 with `Retry-After`. Requests with an unknown token or a wrong signature are refused before they are counted.
- **Pagination:** cursor based: `?cursor=…&limit=…` returning `{ items, nextCursor }`.
- **Versioning:** additive changes within `v1`. Event payloads carry `v`.

## Resources

| Area | Routes | Milestone |
| --- | --- | --- |
| Health | `GET /healthz`, `GET /readyz` | M0 |
| Auth | `GET /auth/login?org=…`, `GET /auth/callback`, `POST /auth/logout`, `GET /api/v1/me` | M1 |
| Organizations | `GET /api/v1/orgs`, `POST /api/v1/me/active-org` | M1 |
| Projects | `GET|POST /orgs/:org/projects`, `GET|PATCH /orgs/:org/projects/:id` | M1 |
| Sessions | `GET|POST /orgs/:org/sessions`, `GET|PATCH /orgs/:org/sessions/:id`, `POST …/:id/end` | M1 |
| Deleting sessions | `DELETE /orgs/:org/sessions/:id`, `POST /orgs/:org/sessions/delete` with `{ sessionIds }` (1 to 200) → 202 `{ deleting, refused }`; repeating it is harmless. `GET /orgs/:org/session-deletions?owner=me|all` → `{ deleting, delayed }`. See [session-lifecycle.md](session-lifecycle.md#deleting-a-session) | M23 |
| Personal marks | `PUT|DELETE /orgs/:org/sessions/:id/pin`, `PUT …/:id/seen` → 204. Browser only; see [below](#pins-and-what-is-unread) | M12 |
| Move | `POST /orgs/:org/sessions/:id/move` `{ providerProfileId }` → 202 with the session; see [session-lifecycle.md](session-lifecycle.md#moving-to-another-provider) | M9 |
| Machine | `POST /orgs/:org/sessions/:id/machine/wake` `{ startNew }`, `POST …/machine/pause` → 202 with the session; see [session-lifecycle.md](session-lifecycle.md#waking-a-machine-without-a-message) | M7 |
| Clear | `POST /orgs/:org/sessions/:id/clear` → `{ cleared }`; see [session-lifecycle.md](session-lifecycle.md#clearing-the-conversation) | M7 |
| Compact | `/compact` as the `body` of a message; 422 `compaction_not_supported`. See [session-lifecycle.md](session-lifecycle.md#compacting-the-conversation) | M14 |
| Session defaults | `GET /orgs/:org/session-defaults?projectId=…`: the limits of a new session, the provider profiles it may use, and the one each harness gets without a choice | M1, M9 |
| Messages | `GET|POST /orgs/:org/sessions/:id/messages` | M1 |
| Images of messages | `POST /orgs/:org/attachments?name=…&projectId=…` with the image as the body → 201; `DELETE …/attachments/:id` before it is sent; `GET /orgs/:org/sessions/:id/attachments/:attachmentId`; see [below](#send-images) | M11 |
| Skills | `GET, POST /orgs/:org/skills`; `GET …/skills/templates`; `POST …/skills/read` (an upload) and `…/skills/look` (a repository) show what is there and store nothing; `GET, PATCH, DELETE …/skills/:id`; `PUT …/skills/:id/content` makes a version, `basedOn` the one it changes; `POST …/skills/:id/refresh`; `GET …/skills/:id/versions[/:version]`; `GET, PUT /orgs/:org/sessions/:id/skills`; `skillIds` of a new session, without which it has those that are on by default | M17 |
| Plugins | `GET, POST /orgs/:org/plugins`; `POST …/plugins/read` (an upload) and `…/plugins/look` (a repository) show what is there and store nothing; `GET, PATCH, DELETE …/plugins/:id`; `GET …/plugins/:id/file?path=`; `POST …/plugins/:id/look` says what is newer, `POST …/plugins/:id/refresh` takes it; `GET …/plugins/:id/versions`; `GET, PUT /orgs/:org/sessions/:id/plugins`. What a plugin runs has a hash, `contents.runs`; adding and refreshing need it as `acknowledge`, or answer `409` with `reason: not_acknowledged`. A connector for a server with an address is made with `POST …/connectors` and `plugin: { id, server }`; `url` and `scope` have to be the plugin's, and `replace: true` puts it in the place of the one that is there. `servers` of a plugin, and of one in a session, says for each MCP server what it uses and its `state`: `ready`, or why not. Adding, enabling and refreshing add missing connectors. `PUT …/sessions/:id/connectors` without one that a plugin needs, and `DELETE` or disabling of one that came with a plugin, answer 409 with `details` `{ reason: 'required_by_plugin', connector, plugins }` ([0058](decisions/0058-servers-of-plugins.md)) |
| Models and modes | `GET /orgs/:org/harness-models?projectId=…`: for every enabled harness its models, efforts and permission modes, and what the settings leave of them | M9 |
| Stream | `GET /orgs/:org/sessions/:id/events` (SSE) | M1 |
| Turns | `POST /orgs/:org/sessions/:id/turns/:turnId/interrupt` `{ keepBackground? }`, `POST …/turns/:turnId/send-now`, `POST …/turns/:turnId/activities/stop`, `POST …/activities/:activityId/stop`, `POST …/activities/:activityId/messages` | M1, M11 |
| Approvals | `GET /orgs/:org/sessions/:id/approvals`, `POST …/approvals/:id` `{ decision, remember?, answers? }`: `remember` is `session` or `always`, with `allow` and for an approval with `rememberable`; `answers` by the ID of the question, with `allow` and for an approval with `questions` | M1 |
| Remote access | `GET|POST /orgs/:org/sessions/:id/access`, `GET|DELETE …/access/:grantId`, `GET …/access/:grantId/stream?ticket=…` (WebSocket). Browser only. `POST …/sessions/:id/pages`, `PATCH …/pages/:grantId`, `POST|DELETE …/sessions/:id/ssh`, `GET|POST /api/v1/me/ssh-keys`, `DELETE …/ssh-keys/:id`; see [below](#open-a-terminal-or-a-port) | M7, M15, M16 |
| Providers | `GET|POST /orgs/:org/provider-profiles`, `PATCH …/:id` `{ name?, note? }` (409 `conflict` when another profile has the name, 404 for one that is removing; see [below](#describe-a-provider-profile)), `POST …/:id/validate`, `POST …/:id/versions`, `POST …/:id/enable`, `POST …/:id/disable`, `DELETE …/:id`, `POST …/:id/remove-now`; see [below](#delete-a-provider-profile). `GET /orgs/:org/provider-regions`: regions for a new profile with their measured distance from the platform, the nearest first | M2, M4 |
| Harness accounts | `GET|POST /orgs/:org/harness-accounts`, `DELETE …/:id`, `…/:id/rotate` (a new credential); `…/harness-sign-ins` signs in with the vendor's own program | M2 |
| Connectors | `GET|POST /orgs/:org/connectors`, `GET|PATCH|DELETE …/:id`, `…/:id/credential`, `POST …/:id/refresh`, `PUT …/:id/tool-rules`; `GET|PUT /orgs/:org/sessions/:id/connectors`. `PATCH` takes `displayName`, `status`, `credentialMode` and `policy`; the short `name` never changes | M3 |
| Connector sign-in | `PUT …/connectors/:id/oauth` `{ client, scopes }` (admin), `POST …/connectors/:id/oauth/start` → `{ authorizationUrl, expiresAt }` (browser only), `GET /oauth/connectors/callback` (public; the state is the authority), `DELETE …/connectors/:id/credential` to sign out | M3 |
| Secret sources | `GET|POST /orgs/:org/secret-sources`, `GET|PATCH|DELETE …/:id`, `PUT …/:id/configuration`, `POST …/:id/validate` (admin; anybody for their own) | M3, M18 |
| Sign-in to AWS | `POST …/secret-sources/:id/aws-sign-in` starts it, `POST …/aws-sign-in/check` asks whether it was confirmed, `DELETE …/aws-sign-in`; `GET …/aws-accounts`, `GET …/aws-accounts/:accountId/roles` (whoever signed in) | M18 |
| Identity | `GET /identity/.well-known/openid-configuration`, `GET /identity/keys`: the public half of the key that signs identity tokens. No sign-in | M18 |
| Secret bindings | `GET /orgs/:org/secret-bindings?projectId=…` (members), `POST` and `DELETE …/:id` (admin), `GET|PUT /orgs/:org/sessions/:id/secret-bindings` | M3 |
| Git hosts | `GET /orgs/:org/git/hosts`: what the caller can do with each host. `GET|PUT|DELETE /orgs/:org/git/apps/:host`: the App (admin; never answers the secret) | M10 |
| Git accounts | `GET /orgs/:org/git/accounts?owner=me|all` (`all`: admin), `POST` `{ host, token }`, `DELETE …/:id`; `POST …/git/accounts/oauth/start` → `{ authorizationUrl, expiresAt }` (browser only); `GET /oauth/git/callback` (public; the state is the authority); `POST …/git/accounts/:id/check` → `{ account, repository, missing, repositories }` tries it at its host | M10, M13 |
| Repositories | `GET …/git/accounts/:id/repositories?query=…`, `GET …/git/accounts/:id/branches?repository=owner/name&query=…`, both with pages, for the caller's own accounts; `POST …/git/resolve` `{ address, host?, accountId? }` → `{ host, repository, accountId, ref }` for anything that somebody pastes | M10, M13 |
| Work in a repository | `POST …/sessions/:id/repositories`, `DELETE …/repositories/:repositoryId?files=keep|delete`; `GET …/sessions/:id/repository`; `POST …/repository/operations` → 202, `GET …/repository/operations/:operationId`; `POST …/repository/pull-request`, `POST …/repository/pull-request/refresh` | M10, M13 |
| Files and outputs | `POST …/sessions/:id/workspace/query`, `GET …/workspace/file?path=…`, `GET …/sessions/:id/outputs`, `GET\|DELETE …/artifacts/:artifactId`; see [below](#look-at-files-commits-and-outputs) | M14 |
| Background work | `GET …/sessions/:id/processes`, `POST …/processes/:processId/stop`, `GET …/turns/:turnId/activities/:activityId/output?bytes=…` | M11 |
| Connector of a harness | `POST …/connectors/:id/harness-sign-ins` `{ harness }` → `{ id, authorizationUrl, expiresAt }`; `POST …/harness-sign-ins/:signInId` `{ returnAddress }` and `DELETE` of it; `DELETE …/connectors/:id/harnesses/:harness/sign-in` to sign out; `PUT …/connectors/:id/oauth` takes a client with its `callbackPort`, and ends the sign-ins made with another one; `POST /orgs/:org/connector-address-checks` `{ url }` → `{ kind }`; `GET, POST …/sessions/:id/machine-sign-ins` lists the sign-ins on a machine and keeps one (owner). Browser only, and without `Idempotency-Key` where a secret goes through | M3 |
| MCP servers on the machine | `GET …/sessions/:id/machine-servers`; `PUT …/repository-servers` `{ digests, enabled }` and `POST …/machine-servers/remove` `{ name, origin }` (owner) | M3 |
| Settings | `GET|PUT /orgs/:org/settings`, `POST …/settings/preview`, `GET …/settings/history`, `POST …/settings/rollback`, `POST …/settings/rollback/preview`; the same below `/api/v1/platform/settings` | M5 |
| Usage | `GET /orgs/:org/usage`, `GET /orgs/:org/sessions/:id/usage`, `GET /orgs/:org/harness-accounts/limits?owner=me|all`, `POST /orgs/:org/harness-accounts/:id/limits/refresh` | M5, M9 |
| Audit | `GET /orgs/:org/audit` | M1 (read), grows per milestone |
| Members | `GET /orgs/:org/members`, invitations, role changes | M5 |
| API tokens | `GET|POST /orgs/:org/tokens`, `DELETE …/:id` (service); `GET|POST /api/v1/me/tokens`, `DELETE …/:id` (personal). Browser only: no token can make a token. | M6 |
| Account pools | `GET|POST /orgs/:org/harness-account-pools`, `GET|PATCH|DELETE …/:id` | M6 |
| Webhooks | `GET|POST /orgs/:org/webhooks`, `GET|PATCH|DELETE …/:id`, `POST …/:id/rotate-secret`, `GET …/:id/deliveries` | M6 |
| Event subscriptions | `GET|POST /orgs/:org/subscriptions`, `GET|PATCH|DELETE …/:id`, `GET …/:id/deliveries`, `POST …/deliveries/:deliveryId/redeliver` | M6 |
| Inbound hook | `POST /hooks/v1/:endpointId` (signature, no cookie or token) | M6 |
| Management MCP | `POST /mcp/v1/manage` (API token) | M6 |
| OpenAPI | `GET /api/v1/openapi.json`, generated from the contracts | M6 |
| Runtime | `GET /runtime/v1/connect` (WebSocket upgrade) | M1 |
| Runtime access | `GET /runtime/v1/access/:grantId` (WebSocket upgrade, token of the grant) | M7 |

### Tokens, cost and limits

`GET …/usage` takes `groupBy` (`user`, `project`, `profile`, `harness`, `model`, `account`), `owner` (`me`, or `all` with `usage.read`), `from`, `to` and `accountMode`. Its `tokens` has the total, a row for each group, the days (UTC), and `unpricedModels`.

- `costMicros` is money, of turns with an API key. `listPriceMicros` is what all other turns would have cost, and nobody pays it. Both leave out `unpricedTurns`. `partialTurns` ended without a final report and count with what was known by then.
- Machines belong to no model or account: grouped by those, `rows` is empty. `accountMode` filters tokens only.
- `turn.completed`, `turn.failed` and `turn.interrupted` carry `cost`: the tokens, `billed`, `costMicros` or null, and `costSource` (`reported`, `computed`, `none`). `partial: true` says that the turn was cut off and used at least that. `unreported` names the counts of the cache that the harness said nothing about; they are 0.
- `turn.interrupted.backgroundOnly` is true when the agent was done and only what it had left running ended with the machine. Nobody has to send that message again.
- `turn.usage` has what a turn used until then, in `modelUsage`. The last one counts, until the turn ends with its `cost`.
- `GET …/harness-accounts/limits` answers for subscriptions: the windows as the vendor names them, how much is used, when they reset and when that was seen, the last limit that ended a turn, and for accounts without windows the tokens that we counted. `owner=all` needs `usage.read`. `source` is `turn` or `live`: where the newest number came from.
- `POST …/harness-accounts/:id/limits/refresh` asks the vendor, at most once a minute for an account, and answers `{outcome, limits}` with the newest that is known. `outcome` is `live`, `turned_off` (the setting `usage.liveLimits`), `unsupported` (the stored login of this harness cannot read them), `login_refused` or `unavailable`. Only for one's own subscriptions: any other account is 404. Needs `harness_account.use`, and no `Idempotency-Key`.
- `turn.limits` says that a turn reported limits. `turn.failed.limit` is there when a limit ended the turn; `error` then says so in words, with the time of the reset if it is known.

See [0023](decisions/0023-reported-cost-and-limits.md) and [0029](decisions/0029-live-limits.md).

### Budgets for money

Three settings limit what turns with API keys may cost in a calendar month (UTC), in millionths of a US dollar: `budget.monthlyCostMicros` (the organization), `budget.monthlyCostMicrosPerProject` and `budget.monthlyCostMicrosPerUser`, which people can lower for themselves. They are changed, locked and audited like every other setting.

- Once a budget is used up, a message or a session with a first message is refused with 429 `budget_exceeded` and `details` `{setting, scope, budget, limit, resetsAt}`; `budget` is `organization`, `project` or `user`. Turns with a subscription or without an account are never refused.
- It is checked again when a turn is sent to its machine. One that was accepted before then ends with `turn.failed`, and the audit log has `turn.refused`. Turns that already run go on.
- `budget.warning` follows a turn that left at most 20% (`level: "warning"`) or nothing (`"exceeded"`) of a budget, with its `scope`, the `percent` used and `resetsAt`; once for each level in a session.
- `GET …/usage` has `costBudgets` for the current month, whatever period is asked for: the caller's own, and with `usage.read` those of the organization and its projects. `unpricedTurns` are missing in `usedMicros`.

See [0027](decisions/0027-cost-budgets.md).

### Usage and rollback preview

`GET …/usage` includes `busySessions: {organization, caller}`: the sessions that the quotas count now. `POST …/settings/rollback/preview` (organization and platform) answers what a rollback to a version would change, without writing. A message to a session whose machine is paused is refused with `budget_exceeded` once the organization has used its machine hours; one that was queued before is failed by the worker with the same reason.

### Sign in to a connector

The web app calls `POST …/oauth/start` and opens `authorizationUrl` in the same tab. When a sign-in cannot start, the answer is 422 `connector_sign_in_failed` with `details.reason`. The browser comes back to `/o/<org>/settings/connectors/<id>?signIn=success`, or with `signIn=denied` or `signIn=failed` and a `reason` (`ConnectorSignInProblem`). If it is not known who came back, it goes to `/` with the same query. `ConnectorView.oauth` has the state of the caller's sign-in: `signed_out`, `signed_in` or `sign_in_again`.

### Describe a provider profile

A profile has a `note`, or null: one line of plain text, at most 200 characters, that says what the provider is good for. `POST …/provider-profiles` takes it, and `PATCH …/provider-profiles/:id` with `{ "note": "…" }` changes it; null or an empty text removes it. Line breaks become spaces. It needs `provider.manage`, makes no version, leaves sessions alone and is in the audit log as `provider_profile.change_note` with the old and the new text.

`machine` is read from the configuration of the current version: `region`, `instanceType`, and `vcpus`, `memoryMib` and `diskMib`, each with `min` (always there) and `max` (the most it can become). What the provider or the plan decides is missing, so a profile without sizes can have an empty `machine`. An EC2 profile names its type and its disk, not the processors and the memory of the type.

### Delete a provider profile

`DELETE …/provider-profiles/:id` needs `provider.manage`, which no token can have, and answers `{ state }`:

- `removed`: gone, and its credentials are revoked. One that sessions, machines, usage or webhooks refer to stays in the database, and old sessions and usage reports still show its name.
- `removing`: it had machines, so its provider is cleaned up first. The list of profiles has it in `removing`, with `requestedAt`, the `error` that keeps the cleanup from finishing, and `credentialsReplaced`. Every other route answers 404 for it.

It is refused with 409 `conflict` while the profile has a machine that is not destroyed, a queued or running turn, or a webhook or setting (default or allowed profile) that names it. The message says which. `POST …/:id/remove-now` ends a removal without the cleanup, and is 409 before the profile was deleted. Machines may remain at the provider.

Settings cannot name a deleted profile as default or allowed, also by a rollback. Its hourly rate may stay, because past costs are calculated from it.

### Give secrets to sessions

`POST …/secret-sources` with `{ name, projectId?, config, credential }`:

| `config.kind` | `config` | `credential` | Fields it gives |
| --- | --- | --- | --- |
| `static` | nothing else | `{ value }` | `value` |
| `vault` | `address`, `auth` (`token` or `approle`), `engine` (`kv2` or `dynamic`), `path`; optional `namespace`, `mount` (`secret`), `authMount` (`approle`), `caCertificate` (PEM) | `{ token }` or `{ roleId, secretId }` | what is stored there, such as `username` and `password` |
| `aws_role` | `region`, `roleArn`; optional `externalId`, `sessionName` (`yoke-{sessionId}`), `durationSeconds` (3600) | `{ accessKeyId, secretAccessKey }` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` |
| `aws_sso` | `startUrl`, `ssoRegion`, `region`; `accountId`, `accountName` and `roleName` once they are chosen | nothing: somebody signs in | as `aws_role` |
| `vpn_wireguard` | `endpoint` (`<host>:<port>`), `serverPublicKey`, `routes` (private IPv4 ranges), `firstAddress`; optional `machines` (10, at most 64), `dnsServers`, `dnsDomains` | nothing, or `{ presharedKey }` | none: machines join it |

`POST …/secret-bindings` with `{ sourceId, projectId?, mode, delivery }`. `delivery` is `{ "type": "environment", "variables": { "DB_PASSWORD": "password" } }`, or `{ "type": "aws_container" }` for a role whose keys AWS SDKs shall fetch themselves. `mode` is `always`, or `optional` for sessions that name the binding in `secretBindingIds` when they are created or in `PUT …/sessions/:id/secret-bindings` later. A change is on a running machine within seconds, and counts from the next turn where `availability` is `turn`.

`GET …/sessions/:id/secret-bindings` also says where the values are (`availability`: `machine` or `turn`), whether the machine is too old to have them outside of turns (`outdatedMachine`), and in `githubToken` whether the session has the token of its owner's GitHub connection: `{ state, account, auth }` with the state `given`, `off` (left out of the session), `setting`, `limited`, `own_variable` or `no_account`. `githubToken: false` in `PUT` leaves it out, `true` gives it again.

A session goes without bindings of the mode `always` that it names in `leftOutSecretBindingIds` when it is created, or in `leftOutBindingIds` of `PUT …/sessions/:id/secret-bindings` (not there: as before). `GET` lists them in `leftOut`. For a connection of the organization with `required`, that is a 409 `conflict`.

A turn starts without a connection that cannot be used, unless the source has `required: true` or the setting `connections.whenUnavailable` says otherwise. `failure` of a source is `{ since, code, problem, sessions }` while turns do not get it, and `source.problem` of a binding the same for who only uses it. `code` is `sign_in_required`, `disabled`, `not_allowed` or `unavailable`. The stream has `resource.changed` with `{ resource: { kind, id, name }, problem }` when a connection, connector, skill, plugin or git account begins to be missing (`{ code, reason }`) or works again (`null`).

A `vpn_wireguard` source takes only the delivery `{ "type": "private_network", "required": false }`. `GET …/secret-sources/:id/peers` has the public key of each machine for the server. `GET …/sessions/:id/networks` says how joining went (`joining`, `connected` or `failed` with a `problem`), and `POST …/sessions/:id/networks/join` tries again. With `required`, here or at the source, a turn waits for the network, and fails when the machine could not join.

With `scope: "personal"` instead of a `projectId` the source belongs to the caller: `static`, `aws_role` and `aws_sso` only, and not when `connections.allowPersonal` is off. Its bindings count for their own sessions only.

For `aws_sso`, `POST …/aws-sign-in` answers with the source, whose `signIn` has `userCode` and `verificationUri` for the caller alone. The app then calls `POST …/aws-sign-in/check` every `pollSeconds` until `status` is `signed_in` or `ended` (`endsAt` says when a login ends that AWS does not renew), lists accounts and permission sets, and stores the choice with `PUT …/configuration`.

Routes that take a credential take no `Idempotency-Key`. API tokens cannot use any of these routes.

### Open a terminal or a port

`GET …/sessions/:id/access` says what the caller can open (`terminal`, `port`, `page`, `ssh` and `desktop`, each `{ available, refusal }`), the allowed ports, what listens on the machine (`listening`, each `{ port, process }`), whether pages may be public, the SSH server with the fingerprint of its key, and the open grants. `POST` with `{ "kind": "terminal" }` or `{ "kind": "port", "port": 3000 }` answers 201 with `{ grant, ticket, ticketExpiresAt, streamPath }`.

The browser then opens a WebSocket at `streamPath?ticket=…` within 30 seconds. Binary messages are data. Text messages are JSON:

| From | Message | Meaning |
| --- | --- | --- |
| api | `{ "type": "ready", "expiresAt": "…" }` | Both ends are joined. With `flow=1` also `flow: { resumeKey, received }`, see below |
| api | `{ "type": "pong", "id": 1, "received": 42, "machineMs": 84 }` | The answer to `ping`: how much input arrived, and how far the machine is from the api (null while unknown) |
| api | `{ "type": "ended", "reason": "expired" }` | The last message; `AccessEndReason` has all reasons |
| browser | `{ "type": "resize", "cols": 120, "rows": 32 }` | The window of a terminal changed |
| browser | `{ "type": "ping", "id": 1 }` | Asks for `pong` |
| browser | `{ "type": "ack", "bytes": 65536 }` | So much output was drawn, counted from the start. Only with `flow=1` |
| browser | `{ "type": "close" }` | Ends the grant |

For a terminal, add `&flow=1` to the address to take part in its flow control ([ADR 0030](decisions/0030-typing-into-a-terminal-far-away.md)). The shell is then held up when 512 KiB of output are not acknowledged, so a client that asks for it has to send `ack`. When the connection breaks, open `streamPath?resume=<resumeKey>&from=<bytes of output received>` within 10 minutes, from the same sign-in: the next `ready` has a new key and says how much input arrived, and the output goes on where it stopped. A key that is wrong, late or used is refused with 403. A page that was loaded again and has nothing left opens `streamPath?resume=<resumeKey>&replay=1` instead: `flow.from` says how much output came before what follows, up to 256 KiB of it. Closing with 1000 or no code ends the shell. With 1001, which browsers send when a page goes away, or any other code it waits. The connection that another one replaced is closed with 4001. Without `flow=1` everything is as before, and a broken connection ends the grant.

A port grant is one TCP connection to that port on `127.0.0.1` in the machine. `DELETE …/access/:grantId` ends a grant of any kind, by its user or an admin.

**A desktop** ([ADR 0040](decisions/0040-desktop-of-a-machine.md)): `{ "kind": "desktop", "viewOnly": false }`. The stream is a VNC connection (RFB 3.8) without a password, for a client that says so with `flow=1` with a window of 2 MiB. Before `ready` come `{ "type": "preparing", "step": "installing" | "starting" }`, for up to seven minutes. An `ended` with `refused_by_machine` can have a `problem`: `unsupported_system`, `no_space`, `install_failed` or `start_failed`. The browser sends `{ "type": "active" }` every few seconds while somebody uses keyboard or pointer. With `viewOnly` the machine takes no input, whatever is sent. `desktop` in the answer of `GET …/access` also has `mayDrive` and `watchFirst`; the grant has `viewOnly` and `clipboard`. The settings are `access.desktopEnabled`, `access.desktopControl`, `access.desktopClipboard`, `access.desktopWatching`, `access.desktopIdleSeconds` and `access.desktopIsActivity`.

While somebody uses a desktop, `{ "type": "hold", "held": true }` takes its browser from the agent and `false` gives it back, which also answers what the agent asked for. It is ignored with `viewOnly`. Each new connection has to say it again.

**A port as a page** ([ADR 0024](decisions/0024-pages-of-ports.md), [0038](decisions/0038-ports-in-one-click.md)): `POST …/sessions/:id/pages` with `{ "port": 3000, "label": "Preview", "public": false }` (only the port is required) answers 201 with a grant of the kind `page`. Its `address` is where the page is, for as many connections as it needs, until it is ended. With `"followsServer": true` it ends by itself (`server_stopped`) 30 seconds after the machine reported that nothing listens on the port any more, unless the server is back by then; without it the page stays, and a public one becomes private. `listens` in the grant says whether something listens now, or null where the machine cannot tell. The same port of the session has the same address when it is opened again; while it is open, opening it is a 409 `conflict`. Whoever follows the address without a cookie of the page is sent to `GET /api/v1/pages/:name`, which asks them to sign in if needed and leads back with a ticket that works once; people who may not see it get 404. `PATCH …/pages/:grantId` with `{ "public": true }` lets everybody in who has the address, where `access.publicPortsEnabled` allows it, and `false` takes that back. It is a 409 `conflict` while the server of the port is gone. An installation without `YOKE_PORTS_URL` has the refusal `not_configured`. When nothing listens on the port, the page itself says so (502).

A server that starts on the machine is the event `ports.changed` with `listening` (all of them) and `opened` (those that are new to this machine).

`browser.changed` has `browser` (`held`, `driving` while the agent uses it, `asked` and `opened`) and `news`: `opened` when a program opened a link, `asked` when the agent wants a person, or null. The same is in `machine.browser` of a session, which is missing where the agent shares no browser.

**SSH** ([ADR 0039](decisions/0039-ssh-through-the-control-plane.md)): `POST …/sessions/:id/ssh` answers 201 with `{ grant, server: { host, port, hostKey }, username, directory }`. The user name is all it takes to log in, so treat it as a password; it is shown once. `GET` and `POST /api/v1/me/ssh-keys` list and add public keys of the person, `DELETE …/ssh-keys/:id` removes one and cuts who uses it. With a key, the user name is the ID of a session.

`ssh` in the answer of `GET …/access` also has `names` (whether one-time names are allowed, `access.sshNamesEnabled`), `hasKey` (whether the caller has registered a key) and `directory`. Without names, `POST …/ssh` is a 422 `not_allowed_by_policy` whose `details.setting` is `access.sshNamesEnabled`. A grant of the kind `ssh` has `ssh: { by: "name" | "key", key: { name, fingerprintEnd } | null, connections }`, where `connections` is how many are open now; for other kinds it is null. `DELETE …/access/:grantId` ends one, and `DELETE …/sessions/:id/ssh` all that the caller may end: it answers `{ "ended": 2 }`. A key can log in again after that.

Refusals: 403 `forbidden` (role, not the owner), 422 `not_allowed_by_policy` (turned off, port not allowed; `details` names the setting), 409 `machine_not_running` or `session_closed`, 422 `not_supported_by_machine`, 409 `conflict` with 20 open grants in the session. The upgrade itself is refused with 401 (not signed in), 403 (`Origin`, or a ticket that is wrong, used or late) or 404. The settings are `access.terminalEnabled`, `access.portForwardingEnabled`, `access.publicPortsEnabled`, `access.sshEnabled`, `access.sshNamesEnabled`, `access.allowedPorts`, `access.maxGrantSeconds`, `access.adminsMayOpen` and `access.terminalInputIsActivity`.

### Create a session

`POST /api/v1/orgs/acme/sessions`

```json
{ "projectId": "…", "harness": "fake", "providerProfileId": "…", "title": "Fix flaky test", "firstMessage": "…" }
```

201:

```json
{
  "id": "…", "title": "Fix flaky test", "harness": "fake", "status": "open",
  "machine": { "generation": 1, "status": "requested", "lifetimeDeadlineAt": null, "idleDeadlineAt": null },
  "effective": { "idleTimeoutSeconds": 900, "maxLifetimeSeconds": 604800, "sources": { "vm.idle_timeout": "platform" } },
  "createdAt": "…"
}
```

The names in `sources` are older than the settings: `vm.idle_timeout` is `session.idleTimeoutSeconds`, and `vm.max_lifetime` is `session.maxLifetimeSeconds`.

The api rejects the request before any compute is asked for when the harness is not enabled, the profile's capabilities cannot meet the session specification, the caller's role does not allow it, or a quota or budget is exhausted. Each has its own error code.

Only `projectId` and `harness` are needed. What is left out is chosen like this:

- `providerProfileId`: the profile in the setting `provider.defaultProfileId`, when it can run the session. Else the only enabled profile that can: of this project, allowed by `provider.allowedProfileIds`, with this harness. Among several, the local one of a development installation. Otherwise the answer is 422 `provider_incompatible`: the api does not guess where code runs.
- `harnessAccountId`: the caller's own account for the harness, else the organization's.
- `title`: the first line of `firstMessage`.

### Work in a repository

`repository`, or up to ten `repositories`, can be given when a session is created by a person or a token. A webhook has one. The owner can change them while the session is open.

```json
{ "repository": { "host": "github", "fullName": "acme/web", "accountId": "…", "ref": "main" } }
{ "repository": { "url": "https://github.com/acme/public" } }
```

- With `fullName` it is cloned with a git account of the session's owner: the one named, or the one connected last. With `url` as anybody could, so it has to be public. `ref` is a branch, a tag or a commit; without it the default branch.
- Creating a session never asks the host. Refusals: 422 `git_account_required` (none that works), 422 `not_allowed_by_policy` with `details.setting` (`git.*`).
- `Session.repository` has the `status` (`pending`, `cloning`, `ready`, `failed`), the `problem` (`GitCloneProblem`) and the `branch` and `commit` as of the last turn.
- The clone is part of the first turn on a machine. The events `repository.status` say `cloning`, then `cloned` or `failed`, and `moved` when a turn left another branch or commit checked out. After `failed` comes `turn.failed`, and the next message tries again.
- With an account, and if `git.branchPerSession` is on, the session works on `Session.repository.workBranch`, made from `baseBranch`.
- `POST …/sessions/:id/repositories` takes one more, by the same rules, → 201 with it as `pending`. A running machine clones it at once, between turns; otherwise the next turn does. The event is `repository.added`, and `repository.status` with `turnId: null` follows. One that is there already is 400 `validation_failed`.
- A clone that takes more than a second sends `repository.progress` with the `phase` (`history`, `files`) and the `percent` that git reports, at most once a second. Of each repository only the newest is kept.
- `DELETE …/sessions/:id/repositories/:repositoryId?files=keep|delete` → `{ operation }`. Git gets no credential for it from then on. `delete` needs an idle, running machine; the `operation` says when the files are gone. The event is `repository.removed`. Both need `repository.change`, and are in the audit log as `repository.add` and `repository.remove`.
- `GET …/repository` answers the last report of the machine (`changes`, null when nothing changed yet), the pull request and suggested texts. Whoever can read the session can read it.
- `POST …/repository/operations` takes a `RepositoryAction` (`refresh`, `diff`, `commit`, `push`, and `clone` for one that failed) and needs `repository.change`. The operation has an `outcome` within seconds; `expiresAt` says when it counts as `timed_out`. Refusals before the machine is asked: 409 `session_busy`, `session_closed`, `machine_not_running` or `repository_not_ready` with `details.problem` (`RepositoryProblem`), 422 `git_account_required` or `not_allowed_by_policy`.
- `POST …/repository/pull-request` needs a pushed branch with commits that the base does not have. If one is open already, it is answered.
- The events are `repository.changes` with the counts, and `repository.committed`, `repository.pushed` and `repository.pull_request` for what a person did or the host said. The audit log has `repository.commit`, `repository.push` and `repository.pull_request`.
- Errors of the host are 422 `git_host_failed` with `details.reason` (`GitProblem`). The browser comes back from connecting to `/o/<org>/settings/git?connect=success`, or with `denied` or `failed` and a `reason`; to `/` when it is not known who came back.

### Look at files, commits and outputs

`POST …/workspace/query` asks the machine one question and waits for the answer. It changes nothing.

```json
{ "kind": "list", "path": "web/src" }
{ "kind": "diff", "repository": "web", "range": { "kind": "base_to_files" }, "path": "src/index.ts" }
```

- The questions are `overview` (repositories, branches, commits that were not pushed), `list`, `search`, `file`, `log`, `commit`, `compare` and `diff`: `WorkspaceQuery` in `packages/contracts/src/workspace.ts`. Paths start at the workspace, and a repository is named by its path, so a session can have several.
- Every answer is bounded: 500 entries of a folder, 200 files found, 100 commits, 1000 changed files, 512 KiB of a file or a diff. A cut answer says so, or how to ask for the next page.
- `GET …/workspace/file` streams a file, also of a commit, up to `workspace.maxDownloadBytes`. `download=1` saves it and is in the audit log. Images, PDF, sound and film are shown by the browser; everything else is a download. It and `GET …/artifacts/:id` answer a `Range` with one part (206, or 416).
- Both need `workspace.read`, which only the owner of a session has. No API token has it.
- Refusals: 409 `machine_not_running`, 422 `not_allowed_by_policy` (`workspace.filesEnabled`), and 422 `workspace_failed` with `details.problem` (`WorkspaceProblem`), such as `not_found`, `not_allowed`, `too_large`, `busy` or `timed_out`.
- `GET …/outputs` answers from the database, also after the end of the session: the last overview, the artifacts and the images of the conversation. Whoever can read the session can read it. The event `artifact.saved` says that there is a new one.
- `POST …/sessions/:id/previews` with `{ "kind": "file", "path", "commit" }` or `{ "kind": "artifact", "artifactId" }` answers `{ url, expiresAt }`: where an HTML or SVG file is shown apart from the product ([ADR 0048](decisions/0048-previews-and-vendor-artifacts.md)). `url` is null without `YOKE_PORTS_URL`. `GET …/previews/open?path=…` or `?artifactId=…` leads there. Both are for people at a browser, not for API tokens. `previews` in the outputs says whether there is an address, and what pages may load.
- `DELETE …/artifacts/:id` is for the owner of the session. The same file is not kept again afterwards.

### Choose the model and the permission mode

`model`, `reasoningEffort` and `permissionMode` (`auto`, `ask`, `plan`) can be given when a session is created, changed with `PATCH …/sessions/:id`, and sent with a message. `null` means the default of the settings. Whoever may send messages may change them.

- They apply from the next turn that is queued. A turn that runs or waits keeps what it has, and an open approval stays open.
- What a setting forbids is refused with 422 `not_allowed_by_policy` or `setting_locked` and `details.setting`; what the harness does not have with `model_not_available` or `mode_not_available`.
- A stored choice that a setting forbids later falls back to the default when the next turn is queued.
- Changes are the events `session.model_changed` and `session.mode_changed`, with `reason` `user` or `not_allowed`, and the audit entries `session.model` and `session.permission_mode`. `turn.started` says what a turn uses, `turn.model` which model the harness reports.

### Pins and what is unread

What a person keeps about a session for themselves. Whoever may read a session may pin it, also an admin somebody else's; nobody else sees that. `PUT …/sessions/:id/pin` and `DELETE` can be repeated. `PUT …/sessions/:id/seen` says that the person has the session open now, by the clock of the server; the page sends it when it opens, when a turn ends and when its tab comes back. The three change nothing about the session, so they write no audit entry and no event. A program has no list to look at and gets 403.

An item of `GET …/sessions` has `pinned`, `unread`, `awaitingApproval`, `state` and `turnFailure`. `state` is what goes on in the conversation: `working`, `awaiting_approval`, `queued`, `background` (answered, and something that the agent started still runs), `idle`, `failed` (the last turn failed) or `archived`. `turnFailure` says why the last turn failed while `state` is `failed`: an `EndReason`, or the words of the harness. `state` says nothing about the machine, which has `machine.status`, and ends at `machine.lifetimeDeadlineAt`. The rule is `sessionState` in `packages/contracts`, which the web app also applies to the events of the open session. `unread` means that the agent ended a turn, with an answer or a failure, after the caller last had the session open. A session that they never opened is not unread, so nothing lit up for everybody when this was introduced.

The list is ordered by activity, whatever is pinned. The sidebar needs the pinned ones first, and a list in that order would repeat or miss rows when somebody pins while another page loads. So it asks twice: `pinned=only`, and `pinned=without` page by page. Each is a list by activity with a cursor of its own. Without the parameter it is one list of both. `search` finds a part of the title in any case, with every character taken literally.

### Send images

1. `POST …/attachments` takes the bytes of one PNG, JPEG, WebP or GIF as the body and returns `{ id, name, mediaType, bytes, width, height }`. The bytes say what it is; the `Content-Type` of the request is not looked at. The api stops reading at the limit.
2. `attachmentIds` of a message, or of a new session, names uploads of the caller, in the order to show them. The text may then be empty. The message in the history, in `message.created` and in the snapshot has `attachments` with what step 1 returned, never the bytes.
3. `GET …/sessions/:id/attachments/:attachmentId` gives the bytes to whoever may read the session.

- An upload can be sent once, and again in the same session, which makes a copy. Any other use is 404 `not_found`, as is somebody else's upload.
- Refusals: 413 `image_too_large` (bytes, or a side over 8000 pixels), 415 `image_type_not_supported`, 422 `too_many_images`, 422 `images_not_supported` (the harness or the model), 422 `not_allowed_by_policy` (turned off), 429 `quota_exceeded` (60 uploads that were not sent) and `rate_limited` (6 at the same time).
- Settings, from the platform down to the user, with locks and limits: `chat.images.enabled` (on), `chat.images.maxBytes` (5 MB, at most 10) and `chat.images.maxPerMessage` (6, at most 20). They are checked again when the message is sent.
- `GET …/harness-models` says with `images` whether a harness takes images and what the settings allow, and with `acceptsImages` whether a model does.
- Webhooks and the MCP endpoint cannot send images.

### Session event stream

`GET /api/v1/orgs/acme/sessions/:id/events` with `Accept: text/event-stream`. Resumable with `Last-Event-ID` (the session-level `seq`). The stream starts with a snapshot event so a client needs nothing else to render.

```
id: 41
event: message.delta
data: {"v":1,"turnId":"…","text":"Looking at the test…"}

id: 42
event: approval.required
data: {"v":1,"approvalId":"…","turnId":"…","source":"gateway","connector":"github","tool":"create_issue","arguments":{…},"expiresAt":"…"}
```

Event types: `snapshot`, `message.created`, `message.delta`, `message.completed`, `tool.requested`, `tool.completed`, `approval.required`, `approval.resolved`, `turn.started`, `turn.model`, `turn.limits`, `turn.usage`, `conversation.compacted`, `turn.completed`, `turn.failed`, `turn.interrupted`, `budget.warning`, `machine.status`, `connector.denied`, `session.updated`, `session.model_changed`, `session.mode_changed`, `session.moved`, `session.cleared`, `resource.changed`, `repository.added`, `repository.removed`, `repository.status`, `repository.progress`, `repository.changes`, `repository.committed`, `repository.pushed`, `repository.pull_request`, `activity.updated`, `activity.message`, `activity.output`, `activity.progress`, `agent.state`, `question.asked`, `turn.hurried`, `turn.joined`. Unknown types must be ignored by clients.

`activity.updated` carries a whole activity, a subagent or a background command: what it is, its status, how it ended and who started it. Its ID is only unique within its turn. `tool.requested` and approvals of a subagent have its `activityId`. `activity.output` replaces the output before, as `repository.progress` does for its repository. The snapshot has `activities` (all that run and the last 30 that ended) and `activeTurn.waiting`. A turn can have several `message.completed` events, one for each time the agent answered. Stopping one activity answers 202 with the activity, 409 `activity_not_stoppable` when it has ended or its harness cannot stop it alone, and needs `session.message`.

A message that is sent while something runs next to the agent goes into the turn that is open, and ends nothing. `turn.joined` says so: `turnId` is the turn of the message and `into` the one that has the answer. The status of the first stays `joined`, and it gets no `turn.completed`. `interrupt` with `keepBackground` stops the main agent alone; where the harness cannot do that it answers 409. `send-now` lets the agent read a waiting message while it works, and answers 409 when the message wants another model or mode than the agent has, or is `/compact`. `sendNow: true` in a message asks for the same as it is sent, for the answer to a question of the agent; where it is not possible the message waits.

An activity can also say which kind of agent it is (`role`), its `model`, its `tokens` and its `cwd`. `activity.progress` has what changed of it, at most every five seconds.

`GET …/output` asks the machine for the end of what a command has written, 64 KiB unless `bytes` says otherwise and 1 MiB at most. `bytes` in the answer is the size of all of it. It works until the turn of the command ends; after that the last `activity.output` is what there is. `GET …/processes` lists what the harness started and what still runs, whether the harness knows of it or not, with `activity` for what it knows. A process has to be 5 seconds old to be listed. Whoever may read the session may read both, and neither keeps the machine awake. Ending a process is for the owner and is in the audit log as `process.stop`. See [0051](decisions/0051-background-work.md).

`session.moved` has `from` and `to`, each with the ID, kind and name of a provider profile. Moving is refused with 409 `session_busy` (a turn is queued or running), 409 `session_closed` (archived), 409 `conflict` (it is there already), 422 `provider_incompatible` or `not_allowed_by_policy`, 429 `quota_exceeded` or `budget_exceeded`, and 404 for a profile or session that the caller cannot see. A token needs `session.message`. The audit log has it as `session.move` with both profiles and the machine that was given up.

Waking needs an `Idempotency-Key` and `session.message`. It is refused with 409 `machine_gone` (nothing to wake; ask again with `startNew: true` if an empty machine will do), 409 `session_closed`, 429 `budget_exceeded`, and for a new machine also 429 `quota_exceeded` and 422 `provider_incompatible` or `not_allowed_by_policy`. Pausing is refused with 409 `session_busy` or `machine_not_running` and 422 `not_supported_by_machine`. The audit log has `machine.wake`, `machine.start` and `machine.pause`. `provider.canPause` of a session says whether its machines can be paused, and is missing when nobody knows.

`session.cleared` has `throughSeq`: the agent does not know messages up to this `seq` any more. Clearing needs an `Idempotency-Key` and `session.message`, and is refused with 409 `session_busy` or `session_closed`. The audit log has it as `session.clear`, without anything that was said.

`machine.status` carries status, generation, both deadlines and a `willLose` flag when the next transition destroys unsaved work, so the UI can warn.

## Runtime channel

`GET /runtime/v1/connect` upgrades to WebSocket. First frame from the runtime: `{ "type": "hello", "token": "<bootstrap or resume token>", "runtimeVersion": "…", "harnesses": ["fake"] }`. The api replies `{ "type": "welcome", "sessionId", "generation", "resumeToken" }` or closes with a policy code. Frames after that are defined in `packages/contracts/src/runtime.ts` and described in [components.md](components.md#runtime-protocol).

## Automation (M6)

There is no separate public API. The routes the dashboard uses are the public API, and a token is one more way to authenticate to them. The usage guide is [../product/api.md](../product/api.md); this section records the design.

```mermaid
flowchart LR
  P[Program] -- Bearer token --> API
  A[Outside agent] -- MCP, Bearer token --> M["/mcp/v1/manage"] -- in-process request, same token --> API
  S[Other system] -- signed POST --> H["/hooks/v1/:id"] --> ST[session start] --> DB[(PostgreSQL)]
  API --> ST
  DB -- jobs, own lane --> W[worker: event delivery] -- signed POST --> R[Subscriber URL]
```

- **Tokens.** Stored as a prefix and a SHA-256 hash; the lookup before a tenant is known is the `security definer` function `find_api_token`. A personal token acts as its user with at most their current role. A service token has an identity of its own (a `users` row with a reserved `.invalid` address and a membership) with the role `viewer`, `member` or `admin`. Scopes narrow the role, never widen it; `projectId` limits a token to one project. Revoking a service token ends its sessions.
- **One way to start a session.** The browser route, a token, a webhook and the MCP tools all go through `apps/api/src/session-start.ts`, so settings, quotas, the budget and the audit trail apply the same way. The audit actor kind is `api_token` or `webhook`; a turn's `trigger` is `user`, `api` or `webhook`.
- **Inbound webhooks.** `POST /hooks/v1/:endpointId`, body up to 1 MiB of JSON. Schemes: `yoke_v1` (`Yoke-Signature: t=<unix s>,v1=<hex>`, HMAC-SHA256 over `<t>.<raw body>`, window of 300 s) and `github` (`X-Hub-Signature-256`). Every valid secret is tried in constant time, and the time is read only after the signature is right. After a rotation the old secret works for `overlapSeconds` (a day by default). An endpoint belongs to the admin who made it and acts with their current role. Modes: `new_session`, or `message_to_session_by_key`, which continues the session recorded for a value of the payload.
- **Repeats.** A delivery is identified by the sender's ID header, or by the hash of the body. The record is written before anything is started. An accepted delivery or a final refusal replays the same answer with `Yoke-Duplicate: true`; a retryable refusal (rate limit, quota, budget, exhausted pool) or a failure is tried again under the same ID. The same signed content under another ID is also a repeat.
- **Outbound events.** `session.created`, `session.ended`, `turn.completed`, `turn.failed`, `turn.interrupted`, `approval.required`, `machine.status`. A delivery row and its job are written in the transaction that appends the event. The worker sends them in a lane of its own (`claim_jobs` filtered by kind), so a slow receiver cannot delay turns. Signed as `yoke_v1` with `Yoke-Event-Id`, `Yoke-Event-Type` and `Yoke-Delivery-Id`. At least once, ten attempts with doubling waits up to an hour; a subscription is disabled after twenty failures in a row. The address must be public `https`; it is checked again when the connection is made, and redirects are not followed.
- **Account pools.** A session created with `harnessAccountPoolId` gets the shared API-key account that was assigned longest ago, chosen under a row lock, and keeps it. An account rests after a rate limit or a refused key: until a minute after its limit resets when the harness said when that is, otherwise longer each time (`restUntil` in `packages/domain`). The list of accounts and the pool say until when, as `rest` and `coolingUntil`. An empty pool is refused with `account_pool_exhausted` (429), never queued and never replaced by another account.
- **Management MCP.** Lives in the api. Each tool call becomes an in-process request to the route above with the caller's own token, so no rule is implemented twice.

Limits: subscription secrets cannot be rotated; order of events per session is best effort after a retry; a GitHub delivery, which carries no time, could be replayed after its record is purged (30 days).
