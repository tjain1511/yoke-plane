# API guide

Programs can do what a person does in the dashboard, under the same rules: settings, quotas, budget, allowed harnesses and providers. The complete description is the OpenAPI document at `/api/v1/openapi.json`.

The examples use these variables:

```sh
YOKE=http://127.0.0.1:8080   # the address of your installation
ORG=acme
TOKEN=yk_…
API="$YOKE/api/v1/orgs/$ORG"
```

## Tokens

A person signed in with a browser makes a token, in the dashboard under **Settings → API tokens**. It is shown once. No token can make another one. The page explains every scope and has the examples of this guide with the address of your installation.

| Kind | Made by | Acts as |
|---|---|---|
| Personal, `POST /api/v1/me/tokens` | member, admin, owner | the person, with at most their current role |
| Service, `POST /api/v1/orgs/:org/tokens` | admin, owner | itself, with its own role `viewer`, `member` or `admin` |

Send it as `Authorization: Bearer <token>`. No CSRF token is needed.

- A token works in one organization. Any other answers `404`.
- `scopes` limit it further: `org.read`, `project.read`, `session.read_own`, `session.read_all`, `session.create`, `session.message`, `session.end`, `session.delete`, `session.delete_all`, `approval.answer`, `harness_account.use`, `connector.use`, `skill.use`, `plugin.use`, `git_account.use`, `repository.change`, `settings.read`, `usage.read`, `audit.read`. `projectId` limits it to one project.
- `session.create` alone uses the default account of the harness. To name an account or a pool it needs `harness_account.use`, to name connectors `connector.use`, to name skills `skill.use`, to name plugins `plugin.use` (and `connector.use` when the plugin has servers with an address; plugins that are on by default come without theirs otherwise), and to name a repository `git_account.use`.
- Role, scopes and revocation are read for every request, so changes work at once. Revoking a service token ends its sessions. Revoking a personal one leaves them to their owner.

Requests are limited for each token (300 a minute) and for all tokens of an organization together (1,200 a minute), if the operator did not change it. Above that the answer is `429` with `Retry-After`.

## A conversation

Requests that create something need an `Idempotency-Key`. The same key with the same body gives the same answer, and nothing is created twice.

```sh
# Create a session. The agent starts with the first message.
curl -sS "$API/sessions" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d '{"projectId": "<project ID>", "harness": "claude-code", "firstMessage": "Run the tests"}'

SESSION=<id from the answer>

# Post a message.
curl -sS "$API/sessions/$SESSION/messages" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d '{"body": "Now fix the first failure"}'

# Show it a picture: upload it, then name it in a message. The text can be empty.
IMAGE=$(curl -sS "$API/attachments?name=screen.png" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/octet-stream' --data-binary @screen.png | jq -r .id)
curl -sS "$API/sessions/$SESSION/messages" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"body\": \"What is wrong here?\", \"attachmentIds\": [\"$IMAGE\"]}"

# Let the next turns use another model, or only plan. A message can carry the same fields.
curl -sS -X PATCH "$API/sessions/$SESSION" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"model": "opus", "reasoningEffort": "high", "permissionMode": "plan"}'

# Go on at another provider. Only the conversation moves: push your files first.
curl -sS "$API/sessions/$SESSION/move" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d '{"providerProfileId": "<profile ID>"}'

# Wake a paused machine without a message, for its terminal or files. If nothing is left to wake, the
# answer is 409 machine_gone: with "startNew": true it starts an empty one.
curl -sS "$API/sessions/$SESSION/machine/wake" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" -d '{"startNew": false}'

# Let the agent forget the conversation. Messages and files stay.
curl -sS -X POST "$API/sessions/$SESSION/clear" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(uuidgen)"

# Let the agent go on with a summary of the conversation. What to keep is not for Codex.
curl -sS "$API/sessions/$SESSION/messages" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" -d '{"body": "/compact keep the API notes"}'

# Stream events. After a lost connection, send the last ID as Last-Event-ID.
curl -sSN "$API/sessions/$SESSION/events" -H "Authorization: Bearer $TOKEN" -H 'Last-Event-ID: 0'

# Answer an approval.
curl -sS "$API/sessions/$SESSION/approvals" -H "Authorization: Bearer $TOKEN"
curl -sS "$API/sessions/$SESSION/approvals/<approval ID>" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"decision": "allow"}'

# End the session. Its machine is destroyed, the conversation stays.
curl -sS -X POST "$API/sessions/$SESSION/end" -H "Authorization: Bearer $TOKEN"

# Delete it for good, or up to 200 at once. There is no way back.
curl -sS -X DELETE "$API/sessions/$SESSION" -H "Authorization: Bearer $TOKEN"
curl -sS "$API/sessions/delete" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"sessionIds": ["<session ID>", "<session ID>"]}'
```

Deleting needs `session.delete`, and `session.delete_all` for sessions of others, which only admins can give. The answer is `202` with `{"deleting": ["…"], "refused": [{"sessionId": "…", "code": "not_found"}]}`. Those in `deleting` are gone for everybody at once, and their machines and content follow. Each session is for itself, and asking again is harmless. `GET $API/session-deletions` says how many still wait for a machine. To delete everything of a filter, read the IDs from `GET $API/sessions?status=archived&limit=100`, page by page, and then send them.

`GET $API/harness-models` lists the models, efforts and permission modes for each harness. Without a choice a session follows the settings of the organization, and the permission mode is `auto`: the agent runs commands without asking. Send `"permissionMode": "ask"` when somebody should answer for each one. Then something has to watch for approvals, or they expire and count as declined.

Connectors keep their rules in every mode: a tool whose rule is "ask" asks in `auto` too. For sessions that nobody watches, set the tools that they use to **Allow** on the page of the connector. An approval with `"rememberable": true` also takes `{"decision": "allow", "remember": "session"}`, or `"always"`, which becomes your own rule for the tool and needs `connector.manage_own`.

Images are PNG, JPEG, WebP or GIF, up to 5 MB each and 6 for a message, unless the settings say otherwise. A new session takes `attachmentIds` too. Uploading needs `session.message`; reading one needs the right to read its session. Claude Code, Codex and Antigravity take images; `images.accepted` in the list of models says so for each harness. An image that is not sent within a day is deleted.

Moving needs `session.message` and works while no turn is queued or running (`409 session_busy` otherwise). The machine at the old provider is destroyed at once, with every file on it. The next message starts one at the new provider, and the agent gets the conversation as text: all of it while it is short, otherwise the newest messages and an extract of the older requests. In the web app it is **Move to another provider** in the menu of the session.

Name a provider profile with `providerProfileId` when several can run the session and the organization has set no default. `GET $API/session-defaults?projectId=…` says which one each harness gets. A profile that an admin deleted answers `404 not_found`; its old sessions can still be read, and moved to another provider.

Errors look like `{"error": {"code": "…", "message": "…", "details": {…}}}`.

## Secrets that sessions get

An admin can give sessions passwords and keys of other systems as environment variables, from a typed value, from Vault or from an AWS role ([setup](../development/setup.md#connections)). They are read anew for every message you send, so a session that slept for days works with current ones. One that cannot be read is left out, and the conversation says which; the turn fails only when the connection is marked as needed or the setting `connections.whenUnavailable` says so.

- Some count for every session of a project. Others you choose yourself, when you create a session (`secretBindingIds`) or later (`PUT /sessions/<id>/secret-bindings`, or **Connections** in the panel of the session). **Settings → Connections** lists all of them by name. The choice counts from your next message.
- The agent and everything it runs can use these values. They are masked in the conversation and in logs when they are at least six characters long.
- In a turn that takes longer than a key lives, a program can ask for the current values at `$YOKE_CREDENTIALS_URL`.

An API token cannot choose secrets. Sessions it starts get those that count for every session.

## What turns cost, and what is left of a plan

**Settings → Usage → Cost and tokens** adds up the turns of this month by model, person, project, account, harness or provider. `GET $API/usage?groupBy=model&accountMode=api_key` gives the same.

- **With an API key** the amount is money at the vendor's list price: Claude Code says it itself, for others it is computed from the price list. It is an estimate. An invoice can differ, for example by a discount or for very long prompts.
- **With a subscription** nothing was spent. The page shows tokens, and what they would have cost with an API key, labelled as such.
- **"No price"** means that the price list does not know the model. The sums are then too low, and the page says so. An admin adds a price under **Settings → Rules and limits → Model prices**; it also counts for turns that had none. Turns that have a cost keep it. The list of an organization replaces the platform's as a whole, so it starts as a copy.
- Under **Usage** in the panel of a session, on its **Overview**, is its sum, and below each answer what that turn used.

**Budgets** limit what API keys may cost in a month, for the organization, each project and each person: **Settings → Rules and limits → Quotas and budget**. People can set a lower one for themselves. The usage page shows how much is used, and the chat says so at 80% and when nothing is left. Then messages in sessions with an API key are refused with `budget_exceeded` until the next month (UTC) or a higher limit. Turns that already run end normally, so the sum can be a little above the budget. Turns without a price are not in it. Subscriptions have nothing to do with it.

**Limits of a subscription** are shown with the account (**Settings → Harness accounts**) and behind the gauge next to the model, in the chat and on the page for a new session. The gauge changes colour from 80%. Opening it shows the last known numbers and asks the vendor for new ones, with your stored login and at most once a minute. That works for Codex, and for Antigravity where the sign-in service runs. The login that is stored for Claude Code (`claude setup-token`) is not allowed to read its limits, so there you see what your last turn reported; use outside of Yoke Plane shows after the next turn, and each number says how old it is. Turn the question off with **Live limits of subscriptions** in the settings. With several accounts for one harness, a session uses the one it was started with: its name is at the top of the limits and next to the harness in the panel of the session. If nothing is reported, you see tokens counted by Yoke, which do not say how much is left. A turn that ends because of a limit says so, and when the limit resets if that is known.

People see their own plans. Whoever may read all usage sees everybody's, with the owner's name.

## Repositories

`"repository": { "host": "github", "fullName": "acme/web", "ref": "main" }` lets a session work in a repository of the [git account](git.md) of its owner. `"repository": { "url": "https://github.com/acme/public" }` needs no account. A session takes up to ten as `"repositories": [ … ]` instead. A webhook takes one `repository` and uses the account of the admin who made it. A service token has no git account, so it can only use public addresses.

`GET /git/accounts` lists your accounts, `GET /git/accounts/:id/repositories?query=web` what they reach, `GET /git/accounts/:id/branches?repository=acme/web` the branches. Connecting an account needs a browser.

What a session did in a repository is at `/sessions/:id/repository`. With several, `?repositoryId=` names one:

| Request | What it does |
| --- | --- |
| `GET …/repository` | The branch, its base, the changes as of the last turn, the pull request, and texts to start from |
| `POST …/repository/operations` | Asks the machine for one of `{ "kind": "refresh" }`, `{ "kind": "diff", "path": "…" }`, `{ "kind": "commit", "message": "…" }`, `{ "kind": "push" }`. Answers 202 with an operation |
| `GET …/repository/operations/:operationId` | The operation. Ask again until `outcome` is not null |
| `POST …/repository/pull-request` | `{ "title", "body", "draft" }` opens one from the pushed branch. When one is open already, it is answered |
| `POST …/repository/pull-request/refresh` | Asks the host how it stands |

Everything but the first and third needs the session's owner and, for a token, `repository.change`. An operation that failed has `outcome.ok: false` and a `problem`, for example `nothing_to_commit` or `push_rejected`. After `timed_out` look again before you repeat it: it may have happened.

## Pools of harness accounts

A pool is a set of shared accounts with API keys for one harness (`/harness-account-pools`). A session with `harnessAccountPoolId` gets the account that was given out longest ago and keeps it.

- An account at its limit of sessions (`maxSessionsPerAccount`) is passed over.
- An account whose turn failed because the vendor refused the key rests for 5 minutes, and after a rate limit for 1 minute. Each further failure in a row doubles this, up to an hour. When the harness says at what time the limit resets, the account rests until a minute after that instead. A turn that works, or a new key, ends it.
- The dashboard has them under **Settings → Account pools**, with the sessions of each account, and until when and why one rests. The page of the harness accounts shows that too. Members see them and choose one for a new session; admins change them.
- When no account is left, the answer is `429 account_pool_exhausted`, with `Retry-After` when an account is due back. No other account is ever used instead.

## Webhooks: other systems start sessions

An admin makes a webhook under **Settings → Webhooks**, where the message is previewed against a sample payload, or with `POST /webhooks`: project, harness, account or pool, connectors and a message template. The answer has the `path` to send to and the signing `secret`, once. Its sessions belong to the admin who made it, under their current role.

```sh
SECRET=whsec_…
BODY='{"issue": {"number": 7, "title": "It is broken"}}'
T=$(date +%s)
SIGNATURE=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)
curl -sS "$YOKE/hooks/v1/<webhook ID>" -H 'Content-Type: application/json' \
  -H "Yoke-Signature: t=$T,v1=$SIGNATURE" -H 'Yoke-Delivery-Id: issue-7-opened' -d "$BODY"
```

**Signature.** `yoke_v1`: the header `Yoke-Signature: t=<unix seconds>,v1=<hex>` with HMAC-SHA256 of `<t>.<raw body>`. The time may differ by 300 seconds. `github`: `X-Hub-Signature-256: sha256=<hex>` over the raw body, as GitHub sends it. The secret is used as it is written, including `whsec_`. After `POST /webhooks/:id/rotate-secret` the old one works for another day, or as long as `overlapSeconds` says.

**Template.** `{{issue.title}}` stands for a value of the payload, `{{items.0.id}}` for one in a list. There is no logic. A value can have 10,000 characters and the message 100,000. The text comes from outside, so give such sessions only the connectors they need.

**Conversations.** With `mode: "message_to_session_by_key"` and `conversationKeyPath: "issue.number"`, deliveries with the same value continue one session. When it has ended, the next one starts another.

**Repeats.** A delivery is known by its header `Yoke-Delivery-Id` (`X-GitHub-Delivery` for GitHub, or the name you choose), and without it by its body. A repeat gets the same answer with `Yoke-Duplicate: true`, also while the first is in progress, and starts nothing. The same signed content counts as a repeat even under another ID.

| Answer | Meaning |
|---|---|
| `202` | accepted: `{"deliveryId", "sessionId", "turnId"}` |
| `200` | a GitHub `ping`, ignored |
| `400`, `413`, `415` | not JSON, more than 1 MiB, or another content type |
| `401` | no such webhook, or the signature is missing, wrong or too old |
| `403` | the webhook is turned off |
| `409` | the delivery ID was used with another body |
| `422` | refused by a rule; a repeat gets the same answer |
| `429` | too many requests, or no quota, budget or account now; send it again later with the same ID |
| `500` | failed; send it again |

The page of the webhook, and `GET /webhooks/:id/deliveries`, list what came and why it was refused. The payload is not kept, only its hash, and its first 2,000 characters if `storePayloadExcerpt` is on. What looks like a credential is removed from those.

## Events: other systems are told

An admin subscribes a URL under **Settings → Events**, or with `POST /subscriptions`, to `session.created`, `session.ended`, `turn.completed`, `turn.failed`, `turn.interrupted`, `approval.required` or `machine.status`. The URL must be `https` and public. An event is a POST with the contract `PublicEvent`:

```json
{
  "id": "…",
  "type": "turn.completed",
  "createdAt": "2026-12-29T10:00:00.000Z",
  "organizationId": "…",
  "data": {
    "session": { "id": "…", "projectId": "…", "harness": "claude-code", "status": "open" },
    "turn": { "id": "…", "status": "completed" }
  }
}
```

- Check `Yoke-Signature`. It is made as for webhooks, with the secret of the subscription.
- Answer with a `2xx` status within 10 seconds. Redirects are not followed.
- Anything else is tried again, 10 times in all: after about 10 seconds, then twice as long each time, up to an hour. After 20 failures in a row, over all events, the subscription is disabled.
- The same event can come twice. It has the same `id`, which is also in the header `Yoke-Event-Id`.
- Events of a session are sent in order, but one that has to be sent again comes later than those after it.
- `includeContent` adds the agent's last message of a turn (`turn.text`), the reason of a failure and the arguments of an approval. Without it an event has IDs and statuses only.

The page of the subscription lists what was sent, and **Redeliver** sends it again. So do `GET /subscriptions/:id/deliveries` and `POST /subscriptions/:id/deliveries/:deliveryId/redeliver`.

## Managing sessions over MCP

`/mcp/v1/manage` is an MCP server (Streamable HTTP) for agents outside. It takes the same tokens and scopes:

```sh
claude mcp add --transport http yoke "$YOKE/mcp/v1/manage" --header "Authorization: Bearer $TOKEN"
```

Its tools are `list_projects`, `create_session`, `send_message`, `get_session`, `list_sessions`, `get_messages`, `list_pending_approvals`, `answer_approval` and `end_session`. Each is one request to the API, so a tool call counts as two requests for the rate limits.

`send_message` waits for the answer, 50 seconds or `timeoutSeconds`, and reports progress meanwhile. It returns earlier when the agent needs an approval (`awaiting_approval`). Waiting needs `session.read_own`. With `wait: false` it returns the IDs at once.
