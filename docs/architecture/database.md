# Database

PostgreSQL 17 is the only stateful service. It holds product data, the job queue, idempotency records and the audit log ([ADR 0003](decisions/0003-postgres-as-queue-and-store.md)).

## Conventions

- Primary keys are UUIDv7 (`id uuid`), generated in the application so rows sort by creation time.
- Every tenant-owned table has `organization_id uuid not null` and a row-level security policy. Tables without one are listed under "Global tables" and are deliberately few.
- Timestamps are `timestamptz`, named `*_at`. Durations are integer seconds, named `*_seconds`.
- Status columns are `text` with a `check` constraint. The allowed transitions live in `packages/domain`, not in triggers.
- Money is integer micro-USD. Free-form provider data is `jsonb` with a `schema_version` beside it.
- No cascading deletes across tenant boundaries. Deleting an organization is an explicit job.
- Migrations are plain SQL files in `packages/db/migrations`, applied in order by a small runner, forward only. Each is wrapped in a transaction. Expanding changes ship before the code that needs them; contracting changes ship one release after the code stops using the old shape.

## Entity overview

```mermaid
erDiagram
    organizations ||--o{ memberships : has
    users ||--o{ memberships : has
    users ||--o{ identities : "signs in with"
    organizations ||--o{ projects : owns
    organizations ||--o{ provider_profiles : configures
    organizations ||--o{ secrets : stores
    organizations ||--o{ connectors : registers
    projects ||--o{ sessions : contains
    users ||--o{ sessions : owns
    sessions ||--o{ session_pins : "pinned by users"
    sessions ||--o{ session_views : "seen by users"
    sessions ||--o{ session_vms : "has generations"
    sessions ||--o{ messages : "ordered history"
    sessions ||--o{ turns : runs
    session_vms ||--o{ access_grants : "reached through"
    turns ||--o{ events : emits
    turns ||--o{ approvals : raises
    provider_profiles ||--o{ session_vms : launches
    users ||--o{ harness_accounts : connects
    users ||--o{ git_accounts : connects
    sessions ||--o{ session_repositories : "works in"
    connectors ||--o{ connector_credentials : "signed in to with"
    sessions ||--o{ session_connectors : uses
    organizations ||--o{ settings_values : overrides
    organizations ||--o{ audit_log : records
```

## Tables

### Identity and tenancy

| Table | Purpose | Key columns |
| --- | --- | --- |
| `organizations` | Tenant root | `slug` unique, `name`, `created_at`. `sso_required` is there and nothing reads it yet |
| `users` | A person, global | `email` unique (citext), `display_name`, `disabled_at` |
| `identities` | An OIDC subject for a user | `user_id`, `issuer`, `subject`, unique (`issuer`,`subject`) |
| `memberships` | User in an organization | `organization_id`, `user_id`, `role` (`owner|admin|member|viewer`), unique pair |
| `invitations` | Pending invite, accepted at the first sign-in with that address | `organization_id`, `email`, `role`, `status`, `expires_at`, unique pending (`organization_id`,`email`). `accept_invitations` skips expired ones; the list computes the status `expired`. |
| `web_sessions` | Browser session | `user_id`, `token_hash`, `active_organization_id`, `expires_at`, `revoked_at` |
| `api_tokens` | Programmatic access (M6) | `organization_id`, `kind` (`personal|service`), `user_id`, `prefix`, `token_hash`, `scopes`, `project_id` nullable, `expires_at`, `last_used_at`, `revoked_at` |
| `rate_limits` | Token buckets shared by all replicas | (`organization_id`,`bucket`), `tokens`, `updated_at` |
| `projects` | Grouping inside an organization | `organization_id`, `slug`, `name`, unique (`organization_id`,`slug`) |

### Compute and credentials

| Table | Purpose | Key columns |
| --- | --- | --- |
| `secrets` | Envelope-encrypted values | `organization_id`, `owner_user_id` nullable, `kind`, `ciphertext`, `key_id`, `nonce`, `version`, `rotated_at`. Never selected by ordinary repositories. |
| `provider_profiles` | A connected compute provider | `organization_id`, `project_id` nullable, `kind`, `name`, `note` nullable (for people who choose a provider), `current_version`, `disabled_at`, `removing_at` (deleted, its provider is being cleaned up), `removed_at` (only history shows it), `removal_error`, unique (`organization_id`,`name`) where not removed |
| `provider_profile_versions` | Immutable configuration snapshot | `profile_id`, `version`, `config jsonb`, `credential_secret_id`, `validated_at`, `capabilities jsonb` |
| `secret_sources` | Where secrets of sessions come from (M3) | `project_id` nullable, `kind` (`static|vault|aws_role|aws_sso|vpn_wireguard`), `owner_user_id` (null unless it belongs to one person), `config jsonb` without secrets, `credential_secret_id` (null when it signs in with an identity token), `last_used_at`, `version`, `checked_at`, `problem`, `required`, `failing_since` with `failing_code` and `failing_problem` while turns do not get it, `disabled_at`, `removed_at` |
| `secret_bindings` | Which sessions get a source, as which variables. Never changed, only removed | `source_id`, `project_id` nullable, `mode` (`always|optional`), `delivery jsonb`, `removed_at` |
| `session_secret_bindings` | The optional bindings that a session chose, and those for every session that it goes without | `session_id`, `binding_id`, `chosen_by`, `left_out` |
| `session_unavailable` | What a session goes without until it works again: a connection, connector, skill, plugin or git account. Changed with the event `resource.changed` | `session_id`, `kind`, `resource_id`, `name`, `code`, `reason`, `since` |
| `aws_sign_ins` | The one login of a connection to AWS IAM Identity Center (M18) | `source_id`, `user_id`, `status` (`pending|signed_in|ended`), `secret_id` (code, then tokens), `user_code` while pending, `expires_at`, `ends_at` (only of a login that AWS does not renew), `next_ask_at` (one process at a time asks AWS), `problem` |
| `secret_leases` | What a source made for one turn or one machine, and what can end it early (M18) | `source_id`, `session_id`, `turn_id` or `machine_id`, `released_at` (the machine has no more use for it), `secret_id` (how to end it), `expires_at`, `attempts`, `next_attempt_at`, `ended_at`, `outcome` (`revoked|expired|failed`) |
| `network_peers` | The addresses of a private network, each with its key pair (M18) | `source_id`, `address`, `public_key`, `private_secret_id`, `machine_id` (who borrowed it last: it is free when that machine sleeps or is gone), `removed_at` |
| `machine_networks` | How it went when a machine last joined | `machine_id`, `source_id`, `state` (`joining|connected|failed`), `problem`, `address`, `routes` |
| `identity_keys` | Key pairs with which the installation signs identity tokens. No tenant | `public_jwk`, the private key sealed like a secret |
| `harness_accounts` | A connected harness login or key | `organization_id`, `owner_user_id` (null: shared, never for a subscription), `harness`, `mode` (`api_key|subscription_stored`), `label`, `secret_id`, `revoked_at` |
| `harness_sign_ins` | A sign-in at a vendor that waits for its person ([0032](decisions/0032-harness-sign-in.md)). Nothing of the login | `user_id`, `harness`, `account_id` or `label`, `expires_at` |
| `harness_account_limits` | The newest limits of a subscription, from turns or from the vendor (M9). Older ones are in the events `turn.limits` | `account_id`, `plan`, `windows jsonb` with an `observedAt` each, `observed_at`, `hit jsonb`, `hit_at`, the turns that saw both (none: the vendor was asked), `asked_at`, `ask_failure` |
| `harness_account_pools`, `harness_account_pool_members` | Shared API-key accounts handed out in turn (M6) | pool: `harness`, `name`, `max_sessions_per_account`, `removed_at`; member: (`pool_id`,`account_id`,`harness`), so a pool cannot hold an account of another harness |

### Sessions

| Table | Purpose | Key columns |
| --- | --- | --- |
| `sessions` | The durable conversation | `organization_id`, `project_id`, `owner_user_id`, `harness`, `title`, `status`, `model`, `reasoning_effort`, `permission_mode` (null: the default), `cleared_through_seq` (the last message that the agent no longer knows), `github_token` (false: the session goes without the token of its owner's GitHub connection), `config_version`, `last_activity_at`, `next_message_seq`, `deletion_requested_at`, `deleted_at` (`status` is then `deleting` or `deleted`, which nobody sees) |
| `session_vms` | One row per machine generation | `session_id`, `generation`, `profile_version_id`, `machine_key` unique, `provider_ref jsonb`, `status`, `created_at`, `lifetime_deadline_at`, `idle_deadline_at`, `working`, `last_heartbeat_at`, `harness_session_ref`, `destroyed_at`, `failure`, `superseded_at` (when its session moved to another provider) |
| `session_pins` | What a person keeps at the top of their list | `user_id`, `session_id`, `pinned_at`; key `(organization_id, user_id, session_id)` |
| `session_views` | When a person last had a session open | `user_id`, `session_id`, `seen_at`; same key |
| `messages` | Ordered history kept outside compute | `session_id`, `seq`, `role` (`user|assistant|system`), `body`, `turn_id`, unique (`session_id`,`seq`) |
| `attachments` | Images of messages, without their bytes (M11) | `uploaded_by`, `session_id`, `message_id` and `position` (all null until it is sent), `name`, `media_type`, `bytes`, `width`, `height` |
| `attachment_contents` | The bytes, behind `AttachmentStore` ([0028](decisions/0028-images-in-postgresql.md)) | `attachment_id`, `content bytea` (at most 10 MB) |
| `skills` | A skill (M17). Personal with an owner, of a project, or else of the organization | `owner_user_id`, `project_id`, `name`, `on_by_default`, `current_version`, `disabled_at`, `removed_at` |
| `skill_versions` | Its versions, which never change ([0041](decisions/0041-skills.md)) | `skill_id`, `version`, `description`, `when_to_use`, `origin`, `file_count`, `bytes`, `digest` |
| `skill_contents` | Instructions and files of a version, behind `SkillStore` | `version_id`, `content bytea` |
| `session_skills`, `turn_skills` | The skills a session has now, and the versions a turn was given | `session_id`, `skill_id`, `skill_name`; `turn_id`, `version_id` |
| `plugins`, `plugin_versions`, `plugin_contents` | Plugins ([0047](decisions/0047-plugins.md)), as skills are kept. `contents` says what a version has without its texts | `name`, `current_version`; `contents jsonb`, `origin`, `digest`; `content bytea` |
| `session_plugins`, `turn_plugins` | The plugins a session has now, and the versions a turn was given | `session_id`, `plugin_id`, `plugin_name`, `without_connectors`; `turn_id`, `version_id` |
| `turns` | One agent run | `session_id`, `generation`, `status`, `trigger` (`user|api|webhook`), `started_at`, `ended_at`, `error`, `usage jsonb`, `model`, `reasoning_effort`, `permission_mode` (what it was queued with), `reported_model`, `harness_account_id` and `account_mode` (whose login it ran with, and of which kind then), `waiting_since` (answered, and something still runs), `joined_turn_id` (the message was answered in that turn, and the status is `joined`), `send_now_at`, `pause_requested_at`, `stopped_at` ([0051](decisions/0051-background-work.md)) |
| `turn_model_usage` | What a turn used of one model (M9) | `session_id`, `turn_id`, `model` (null: not named), five token counts, `cost_micros` nullable, `cost_source` (`reported|computed|none`), `ended_at`, `partial` (the turn ended without a final report) |
| `events` | Append-only stream per session | `session_id`, `seq` bigint, `turn_id`, `turn_seq`, `type`, `payload jsonb`, unique (`session_id`,`seq`), unique (`turn_id`,`turn_seq`) |
| `approvals` | A question to a human | `session_id`, `turn_id`, `call_id`, `source` (`harness|gateway`), `connector`, `tool`, `arguments jsonb`, `status`, `answered_by`, `answered_at`, `expires_at`, `activity_id` (the subagent that asks), `remember_connector_id` (set when the answer may be remembered) |
| `session_activities` | Subagents and background commands, as they are now (M11) | primary key (`turn_id`, `id`), `session_id`, `status`, `activity jsonb`, `updated_at`, `stop_requested_at`, `stop_delivered_at` |
| `access_grants` | Terminals, ports, SSH logins and desktops that somebody opened (M7, M15, M16) | `session_id`, `session_vm_id`, `generation`, `user_id`, `web_session_id`, `kind` (`terminal|port|page|ssh|exec|desktop`), `target_port`, `view_only` and `clipboard` (of a desktop), `label`, `page_grant_id` (the page or SSH login a connection belongs to), `page_name`, `is_public`, `follows_server` (it ends with its server) and `server_gone_at` (pages), `ssh_key_id` (SSH with a key), `ticket_hash` and `machine_token_hash` with when they were used, `dial_url`, `expires_at`, `connected_at`, `ended_at`, `end_reason`, byte counts |
| `access_page_visits` | Browsers that a page was opened in | `grant_id`, `user_id`, `web_session_id`, `ticket_hash`, `ticket_expires_at`, `cookie_hash` (null until the ticket was used) |
| `access_ssh_connections` | SSH connections that are open now, to show them. Deleted when they close | `grant_id`, `opened_at`, `seen_at` (one that was not seen for 90 seconds does not count) |
| `user_ssh_keys` | Public SSH keys of people, in all their organizations (M15) | `user_id`, `name`, `type`, `public_key`, `fingerprint`, `last_used_at`, `removed_at` |
| `runtime_tokens` | Bootstrap and resume tokens of runtimes | `session_vm_id`, `token_hash`, `expires_at`, `used_at`, `replaces_id`, `revoked_at` |

### Git accounts and repositories (M10)

| Table | Purpose | Key columns |
| --- | --- | --- |
| `git_apps` | The App of an organization at a host. Without a row, the one of the installation | (`organization_id`,`host`), `slug`, `client_id`, `client_secret_id` |
| `git_accounts` | One identity of a person at a host. Connecting it again brings the same row back | `user_id`, `host`, `host_user_id`, `login`, `auth` (`app|token`), `secret_id`, `expires_at`, `reconnect_required_at`, `revoked_at` |
| `git_oauth_states` | A connection whose browser has not come back. Read once, by `claim_git_oauth_state` | `state_hash`, `user_id`, `host`, `client_id`, `expires_at` |
| `session_repositories` | What a session works in, one row for each repository, and where it is | `id`, `session_id`, `position` (the first is where the agent starts), `directory`, `host`, `full_name`, `account_id`, `requested_ref`, `branch`, `commit_sha`, `status` (`pending|cloning|ready|failed`), `problem`, `generation`, `base_branch`, `work_branch`, `changes` (the last report), `pull_request`, `removed_at` (kept for its history; a name is unique among the others) |
| `repository_operations` | What somebody asked of the repository on a machine, and what came of it | `session_id`, `session_vm_id`, `requested_by`, `action`, `expires_at`, `sent_at`, `outcome` |

`webhook_endpoints.repository` holds what the sessions of a webhook work in, as the API takes it.

### Files and outputs (M14)

| Table | Purpose | Notable columns |
| --- | --- | --- |
| `workspace_requests` | Questions to a machine and their answers, for seconds. Unlogged, because answers can have contents of files | `session_id`, `session_vm_id`, `task`, `expires_at`, `sent_at`, `outcome` |
| `workspace_overviews` | Repositories, branches and commits not pushed, as the machine last told. One row for a session | `session_id`, `overview`, `reported_at` |
| `artifacts` | Files that a session produced, without their bytes. One for each path | `session_id`, `path`, `title`, `file_kind`, `media_type`, `bytes`, `sha256`, `deleted_at` |
| `artifact_contents` | The bytes, behind `ArtifactStore` | `artifact_id`, `content` |

`session_vms.runtime_workspace` is the version of the questions that the runtime of a machine answers; null is none. Decision [0037](decisions/0037-workspace-viewers.md).

`session_vms.browser` is what the machine last said about the browser of its desktop: who has it, what the agent asked for and which site a program opened. Null is none. Decision [0052](decisions/0052-taking-the-browser-of-a-session.md).

`session_vms.mcp_servers` is the last report of the MCP servers that the harness has in its own configuration on the machine. Null is none. Decision [0053](decisions/0053-mcp-servers-of-the-harness.md).

`session_vms.environment_at` is since when the runtime holds values of the session outside of turns; null is none, which a pause waits for. `session_vms.runtime_environment` is whether it can. Decision [0057](decisions/0057-values-on-the-whole-machine.md).

`session_vms.size` is how large the provider made the machine: processors, memory, disk, and what of that is guaranteed. It is read once, after the machine was made, and only shown to people. Null is unknown.

### Connectors (M3)

| Table | Purpose | Key columns |
| --- | --- | --- |
| `connectors` | A registered MCP server definition | `organization_id`, `owner_user_id` nullable (personal), `plugin_id`, `plugin_name`, `plugin_server` for a server of a plugin, `name` (in the names of its tools, never changes), `display_name` (what people see and rename), transport (`http|stdio`), definition, `harnesses` (who connects instead of the gateway), cached tool list, `disabled_at` |
| `connector_credentials` | The credential of one holder (the organization or one user) for a connector. With OAuth the secret holds the tokens | `connector_id`, holder, `secret_id`, `sign_in_required_at` |
| `connector_oauth` | The authorization server of a connector and the platform's client there | `connector_id`, `server jsonb`, `resource`, `scopes`, `client_source` (`entered|registered`), `client_id`, `client_secret_id` |
| `connector_oauth_states` | A sign-in whose browser has not come back. Read once | `state_hash`, `connector_id`, `user_id`, `shared`, `issuer`, `client_id`, `expires_at` |
| `connector_harness_sign_ins` | How a person is signed in to a connector that the harness connects to. The secret is what the vendor's program keeps of it. Deleted with the sign-in, the connector or the membership | `connector_id`, `user_id`, `harness`, `secret_id`, `version`, `expires_at`, `renewing_until` (a lease), `ended_at` |
| `connector_harness_sign_in_starts` | Such a sign-in that waits for its person | `connector_id`, `user_id`, `harness`, `expires_at` |
| `connector_tool_rules` | allow / ask / deny rules | `connector_id`, tool pattern, effect |
| `session_tool_grants` | Tools that the owner of a session allowed for the rest of it. Deleted when the rule changes | `session_id`, `connector_id`, `tool` |
| `session_connectors` | The connectors chosen for a session. Those that its plugins need are not here: they follow from `session_plugins` and the addresses of the plugins' servers | `session_id`, `connector_id` |
| `gateway_tokens` | The per-turn token in the gateway address | `session_id`, `token_hash`, `expires_at`, `revoked_at` |
| `session_repository_servers` | MCP servers of a repository that the owner enabled for a session, by the hash of their definition | `session_id`, `digest`, `name` |
| `connector_refreshes` | One-time permission for the gateway to refresh a tool list | `connector_id`, `token_hash` |

### Settings, audit, operations

| Table | Purpose | Key columns |
| --- | --- | --- |
| `settings_values` | One override at one scope | `organization_id` nullable (platform), `scope`, `scope_id`, `key`, `value jsonb`, `locked`, `cap jsonb`, unique (`scope`,`scope_id`,`key`) |
| `settings_changes` | Versioned history for audit and rollback | `organization_id`, `actor_user_id`, `via`, `key`, `scope`, `before jsonb`, `after jsonb`, `outcome`, `reason` |
| `audit_log` | Append-only security trail | `organization_id`, `actor_user_id`, `actor_kind`, `action`, `target_type`, `target_id`, `outcome`, `detail jsonb` (never secrets), `at` |
| `jobs` | Work queue | `kind`, `key` unique among unfinished, `organization_id`, `payload jsonb`, `run_at`, `attempts`, `leased_until`, `leased_by`, `finished_at`, `last_error` |
| `idempotency_keys` | Deduplicate API and webhook requests | `organization_id`, `actor`, `key`, `request_hash`, `response jsonb`, `expires_at`, unique (`organization_id`,`actor`,`key`) |
| `webhook_endpoints` | An inbound webhook (M6) | owner, project, harness, account or pool, connectors, message template, mode, signature scheme, secrets by reference with the overlap of a rotation, rate limit, `enabled` |
| `webhook_deliveries`, `webhook_signatures` | What arrived, for repeats | endpoint, sender's ID, body hash, status (`processing|accepted|refused|failed`), stored answer; signed content seen |
| `webhook_conversations` | Which session continues for a key | endpoint, key, `session_id` |
| `event_subscriptions`, `event_deliveries` | Outbound events (M6) | subscription: URL, event types, secret by reference, failures in a row, `disabled_at`; delivery: event, attempts, last status, `redelivery_of` |
| `usage_records`, `usage_segments` | Machine time per session for the monthly budget (M5) | record: `session_id`, machine, `started_at`, `ended_at`; segment: one stretch of running time |

### Global tables (no `organization_id`)

`users`, `identities`, `web_sessions`, `schema_migrations`, and platform-scope rows of `settings_values`. `users` is global because one person may belong to several organizations; nothing organization-specific is stored on it.

## Tenancy enforcement

Two independent layers ([ADR 0004](decisions/0004-tenancy-repository-plus-rls.md)):

1. **Repository layer.** Every repository function takes a `TenantContext { organizationId, userId, role }`. There is no function that reads tenant data without one. Queries always include `organization_id = $ctx`.
2. **Row-level security.** The application connects as a role without `BYPASSRLS`. Each request or job runs in a transaction that first executes `set local app.organization_id = '<uuid>'`. Every tenant table has:

```sql
alter table sessions enable row level security;
alter table sessions force row level security;
create policy tenant_isolation on sessions
  using (organization_id = current_setting('app.organization_id', true)::uuid)
  with check (organization_id = current_setting('app.organization_id', true)::uuid);
```

With the setting absent, `current_setting(..., true)` is null and no row matches, so a missing context fails closed. Cross-tenant work (the clock and reconciler loops, sign-in before an organization is chosen) uses narrowly scoped `security definer` functions or a second role limited to the columns those loops need. Migrations run as the owner role.

An integration test creates two organizations and asserts that every tenant table returns zero rows of the other one under each context; the same test fails when a table with `organization_id` has no policy.

## Indexes that matter

| Query | Index |
| --- | --- |
| Session list for a user in an organization | `sessions (organization_id, owner_user_id, last_activity_at desc)` |
| Stream resume | `events (session_id, seq)` (the unique index) |
| History restore | `messages (session_id, seq)`; tool names of omitted turns: `events (turn_id, turn_seq)` |
| Clock loop, idle | `session_vms (idle_deadline_at) where status = 'running' and not working` |
| Clock loop, lifetime | `session_vms (lifetime_deadline_at) where status in ('running','paused','pausing','resuming','booting')` |
| Reconciler | `session_vms (status) where status not in ('destroyed','failed')` |
| Job claim | `jobs (run_at) where finished_at is null` plus `for update skip locked` |
| One usable machine per session | unique `session_vms (session_id) where status not in ('destroyed','failed') and superseded_at is null` |
| Pending approvals for a session | `approvals (session_id) where status = 'pending'` |
| Audit by target | `audit_log (organization_id, target_type, target_id, at desc)` |

The partial unique index on `session_vms` is what makes "two sessions never share a VM and one session never has two that it can use" a database guarantee and serialises provisioning per session. A machine that a session gave up when it moved to another provider may stand beside the new one until its provider has destroyed it; a check allows `superseded_at` only on machines that are `destroying` or `destroyed`.

## Notes from implementation

- `events` and `audit_log` are partitioned by month, and PostgreSQL cannot enforce uniqueness across partitions. `(session_id, seq)` and `(turn_id, turn_seq)` are unique per partition; across a month boundary the session row lock and a duplicate check in `appendEvent` keep them unique.
- The policy reads the tenant through `current_organization_id()`, which treats an empty setting as absent, because a reused connection reports `''` and a plain cast would raise.
- `organizations` has row-level security too, keyed on `id`. Foreign keys between tenant tables include the organization, since foreign-key checks ignore policies.
- Three roles: the owner (migrations, seed, tests), `yoke_app` (what services connect as; no `BYPASSRLS`), and `yoke_system` (cannot log in; owns the narrow `security definer` functions used by sign-in, runtime token exchange, job claiming, the clock loop and the reconciler).
- Job keys are unique per organization and kind among unfinished jobs, so tenants cannot block each other.
- Lookups made before a tenant is known are `security definer` functions that return only an organization and an ID: `find_api_token`, `find_gateway_token`, `webhook_endpoint_organization`. Platform settings, which have no organization, are read and written through `platform_settings` and `write_platform_setting`.
- A service token is a `users` row with `service_organization_id` set and an address under `service-token.invalid`, so no identity provider can sign in as it.
- `claim_jobs` takes a filter by kind, which gives event delivery a worker lane of its own. `purge_deliveries` removes delivery records after the retention window.
- `NOTIFY access_changes` carries the ID of what changed: a grant, a session, a sign-in or an organization; empty for platform settings. It is sent in the transaction of the change, by the repository functions that make it. `session_vms.runtime_access` has what the runtime said it can offer.
- `NOTIFY rights_changes` says that somebody may have lost a right: a role, a membership, a token, a sign-in or a setting changed. It carries the organization's ID, or nothing when more than one is concerned, and is sent in the transaction of the change. Every api and gateway process that holds a stream or a terminal open checks its callers again. It replaces the earlier membership-only channel.
- `turns.request_id` holds the ID of the request that made the turn. `count_sessions`, `count_live_machines` and `measure_jobs` count over all organizations for metrics and return nothing that belongs to one.
- `sessions` has `settings` (the session-scope overrides), `harness_account_id` and `harness_account_pool_id`.
- `sessions` records the provider profile and the effective idle and lifetime values with their sources at creation; `session_vms` has `status_changed_at`; `approvals` has `harness_approval_id`.

## Growth and retention

`events` and `audit_log` grow without bound. Both are range-partitioned by month from the first migration that creates them, so that a later retention rule can drop a partition. There is none yet: messages and events are kept until somebody deletes their session. That deletes its rows in every table of `PURGED_WITH_SESSION` and leaves those of `KEPT_OF_SESSION` (`packages/db/src/repositories/session-deletion.ts`); a new table that refers to a session belongs in one of them, and a test says so. Records of received webhooks and sent events are deleted after 30 days. Images are deleted with their message (`on delete cascade`), and `purge_unsent_attachments` removes those that were never sent.

## Migrations and seed

- `pnpm --filter @yoke/db migrate` applies pending files and records them in `schema_migrations`. In Compose it runs as a one-shot service that the api and worker wait for.
- The migration that adds removal of provider profiles contracts in the same release: it replaces the unique constraint on the names of provider profiles. An api or development seed of the previous release cannot create a provider profile after it, so stop the old services first, as the hosted installer does.
- `seed` is idempotent and development-only: one organization (`acme`), a second one (`globex`) to make tenancy visible, a project in each, and memberships for the local identity-provider users.
