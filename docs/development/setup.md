# Development setup

Needs Podman and a Compose provider. Node, pnpm and PostgreSQL are not needed on the host. Run every command from the repository root.

## Run the stack

```sh
podman compose up -d --build    # start, apply migrations, load development data
podman compose ps               # status
podman compose logs -f api      # logs of one service
podman compose down             # stop; keeps the database
```

| Service | Address |
| --- | --- |
| Web app | http://127.0.0.1:5173 |
| API | http://127.0.0.1:8080 |
| SSH to session machines | 127.0.0.1:2222 |
| Connector gateway | http://127.0.0.1:8090 |
| Identity provider (Dex) | http://127.0.0.1:5556/dex |
| PostgreSQL | 127.0.0.1:5433 |

Development-only accounts: `admin@example.test`, `member@example.test`, `member2@example.test` and `viewer@example.test`, all with the password `password`. The others in `deploy/dex/config.yaml` belong to end-to-end tests and to no organization.

No configuration is required. To override a default, copy [.env.example](../../.env.example) to `.env`.

Edits under any `src/` directory reload within a few seconds. Changes to dependencies, `index.html`, `apps/web/public` or other files outside `src/` need `podman compose up -d --build`.

Sign in through the web address. The web server forwards `/auth` and `/api/v1` to the api, so the browser sees one origin.

## Quality gate

Runs the format check, lint, type check, unit tests, database integration tests and build. It exits non-zero on the first failure.

```sh
podman compose run --rm --build gate
```

For a targeted change, `scripts/check-affected.sh` runs only the tests that it reaches. See [Checks in GitHub Actions](testing.md#checks-in-github-actions) for when that is enough.

## End-to-end walk-through

```sh
e2e/run.sh              # about 2 minutes after the build
e2e/run.sh approvals    # only the files whose path matches
e2e/run.sh --browser docs/development/screenshots    # in Chromium, with pictures; the directory is optional
```

It starts a stack of its own (project `yoke-e2e`, no host ports) with the short timers of `deploy/compose/e2e.yaml`, runs the tests of `e2e/` in it, searches the service logs for the synthetic secret, and removes the project with its database, also after a failure. It does not touch the development stack. Parallel runs need their own `YOKE_E2E_PROJECT` and `YOKE_IMAGE_TAG`. With `--browser` it runs `e2e/gallery/walk-through.mjs` instead, with the default timeouts of the product (`deploy/compose/e2e-browser.yaml`). If that fails, the directory gets a picture of every open page (`failed-*.png`).

## Component gallery

http://127.0.0.1:5173/gallery shows every component of `packages/ui` in every variant and state. After a visual change, check it in a real browser. The pictures go to a directory that git ignores:

```sh
mkdir -p docs/development/screenshots
podman compose build visual
podman compose run --rm -T visual | tar -xC docs/development/screenshots
```

It prints accessibility violations, console errors and sideways overflow for both themes and two sizes, and ends with `No problems found` when there are none. The first build downloads about 1 GB. The unit tests in the gate cover the rest without a browser.

The logo and everything made from it is on `/gallery/brand`; see [../product/brand.md](../product/brand.md).

## Demo mode

The web app with invented data and a backend inside the browser. It needs no API and no sign-in, and shows states that are hard to reach otherwise: a pending approval, a failed turn, a paused machine, a machine about to expire, a sign-in to a connector that ended. A sign-in with OAuth comes straight back, without another server. Every page is labelled "Demo" or "Demo data". Builds without `VITE_DEMO=1` do not contain it.

```sh
podman compose --profile demo up -d --build web-demo    # http://127.0.0.1:5174
```

After changing a page, look at it in a real browser. CI does this for all pages that a change reaches, and keeps the pictures for a week:

```sh
mkdir -p docs/development/screenshots
podman compose --profile visual build web-demo visual-app
podman compose --profile visual run --rm -T visual-app | tar -xC docs/development/screenshots
```

Each page is opened in both themes on a desktop and on a phone, and in light on a tablet. The last two have a touch screen. It reports accessibility violations, errors in the console, pages that scroll sideways (on the phone also at 360 and 430 pixels), and on a touch screen every control under 40 pixels and every text field whose type makes Safari zoom.

While you work on some of them, choose by parts of their names, as in `… run --rm -T visual-app sh -c 'node app.mjs sidebar rules; tar -cC /tmp/app .'`. These variables, given with `-e`, help too:

| Variable | Use |
| --- | --- |
| `VISUAL_ONLY` | Themes and sizes, for example `light mobile` |
| `VISUAL_TABLET=1` | Also saves the pictures of the tablet, in `tablet/` |
| `VISUAL_AT_ONCE` | How many pages at the same time, 4 without it |

## Database

```sh
podman compose run --rm migrate    # apply new files in packages/db/migrations
podman compose run --rm seed       # load development data; safe to repeat
podman compose exec postgres psql -U yoke
```

`yoke` owns the schema and, as a superuser, sees every tenant. The services connect as `yoke_app`, which row-level security restricts to one organization per transaction. To query as they do:

```sql
set role yoke_app;
begin;
set local app.organization_id = '00000000-0000-4000-8000-0000000000a1'; -- acme in the seed
select * from projects;
```

Never edit an applied migration. Add the next numbered file.

**Destructive reset.** Deletes the local database and nothing else:

```sh
podman compose down
podman volume rm yoke-plane_postgres-data
```

`podman compose down -v` also resets the database, and deletes every other volume of the project. The harness logins for live tests are in a volume outside of the project (`deploy/compose/harness-live.yaml`), which it keeps.

## Secrets

Stored credentials are encrypted with the key in `YOKE_SECRETS_KEK` (`<key id>:<32 bytes in base64>`), which the api, the worker and the gateway need. Compose supplies a public one that is refused unless `YOKE_ENV` is `development`. Losing the key loses every stored secret.

To change the key without an interruption:

1. Add the new key to `YOKE_SECRETS_KEKS` and restart the api, the worker and the gateway. Now all of them can read it.
2. Swap them: the new key in `YOKE_SECRETS_KEK`, the old one in `YOKE_SECRETS_KEKS`. Restart them. The worker logs `moved secrets to the current key`.
3. Remove the old key and restart. If the worker logs `secrets cannot be read with the configured keys`, put it back.

## Connections

[The guide](../product/connections.md) says what people see. This section is for who sets them up.

An admin adds a connection under **Settings → Connections**, checks it, and says which sessions get it and under which names. Members see the names there, never a value. They choose the optional ones below the composer when they start a session, or later in the panel of the session. The same through the API ([fields](../architecture/api.md#give-secrets-to-sessions)), with `POST …/secret-sources`:

```json
{
  "name": "Staging database",
  "config": {
    "kind": "vault",
    "address": "https://vault.example.com",
    "auth": "approle",
    "engine": "dynamic",
    "path": "database/creds/agents"
  },
  "credential": { "roleId": "…", "secretId": "…" }
}
```

**Check** on the page of the connection, or `POST …/secret-sources/<id>/validate`, checks the login and the right to read, and makes no database users. For an AWS role it does ask for keys, for 15 minutes, which nobody gets.

- **Without a stored credential.** Choose **Trust this installation**. The page of the connection then shows what to run or paste at AWS or Vault. They fetch the public keys from `<YOKE_PUBLIC_URL>/api/v1/identity`, so that address must be public and https (Vault can also be in the same network).
- **AWS programs** in the machine find the region and the keys by themselves when the connection is given as "Fetched by AWS programs", also as the profile `yoke`: `aws --profile yoke s3 ls`.
- **A Vault with a certificate of your own authority:** paste the certificate of that authority into **CA certificate**. Then only it counts, and sessions that get a token find it in `VAULT_CACERT_BYTES`.
- **A token for Vault** is given as `VAULT_ADDR`, `VAULT_TOKEN`, `VAULT_NAMESPACE` and `VAULT_CACERT_BYTES`, and revoked when the turn ends, or for the rest of the machine when it sleeps. With AppRole or the identity of the installation the login has to be as short as the setting `connections.maxCredentialSeconds` allows (one hour by default) and have no policies but those that the connection names, or be allowed to create tokens.
- **Vault.** Allow the role or token only `read` on the one path. A token is not renewed; when it ends, turns go on without the connection until you enter another one. Every turn that reads a dynamic path makes new credentials, which are revoked after it. A token that you entered needs `update` on `sys/leases/revoke` for that.
- **AWS.** Make an IAM user that can do nothing but `sts:AssumeRole` on this role. `durationSeconds` must not be more than the role allows. With `aws_container` AWS SDKs and the AWS CLI get new keys while they run. Keys that are bound as variables are replaced on the machine before they end, but a program that already runs keeps the old ones.
- **In the machine** a program can read the current values during a turn:

  ```sh
  curl -H "Authorization: Bearer $YOKE_CREDENTIALS_TOKEN" "$YOKE_CREDENTIALS_URL"
  ```

  The answer is `{ "values": { "DB_PASSWORD": "…" }, "expiresAt": "…" }`. More than 20 requests at once are answered with 429, then one more each second.

`YOKE_ALLOW_PRIVATE_SECRET_SOURCES` on the api lets sources use `http://` and private addresses, which a Vault in your own network needs. It is on in development and off elsewhere. `YOKE_STS_ENDPOINT` replaces the public address of AWS STS, for example with an endpoint in your VPC. `YOKE_AWS_SSO_ENDPOINT` does the same for AWS IAM Identity Center; tests point it at a stand-in, which the end-to-end stack has as the service `aws-sso`.

Members can add connections of their own in the same place, for their own sessions only: a fixed value, an AWS role or AWS Identity Center. The setting `connections.allowPersonal` turns that off.

### An AWS role without a stored key

Somebody who may change IAM in the AWS account does two things once. The page of the connection shows both with everything filled in, to copy.

1. **Add the identity provider,** once for each AWS account:

   ```sh
   aws iam create-open-id-connect-provider --url '<YOKE_PUBLIC_URL>/api/v1/identity' --client-id-list 'sts.amazonaws.com'
   ```

2. **Paste the trust policy** into the role: in the console under **IAM → Roles → the role → Trust relationships → Edit trust policy**, or save it as `trust.json` and run

   ```sh
   aws iam update-assume-role-policy --role-name '<role>' --policy-document file://trust.json
   ```

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": { "Federated": "arn:aws:iam::<account>:oidc-provider/<host>/api/v1/identity" },
         "Action": ["sts:AssumeRoleWithWebIdentity", "sts:TagSession"],
         "Condition": {
           "StringEquals": {
             "<host>/api/v1/identity:aud": "sts.amazonaws.com",
             "<host>/api/v1/identity:sub": "organization:<id>:connection:<id>"
           }
         }
       }
     ]
   }
   ```

Then press **Check** on the page of the connection. The condition on `sub` is what keeps every other organization of the installation out; do not leave it away.

### AWS through the Identity Center

For people who open AWS through an access portal. Sessions act in AWS **as the person who signs in**, so prefer an AWS role for a connection that a whole organization shares.

1. **In AWS, once,** by an administrator of the Identity Center: make a permission set that can do no more than agents need, with a **session duration** of at most `connections.maxCredentialSeconds` (one hour by default), and assign it to the person for one account. Under **Settings** note the **AWS access portal URL** and the region of the Identity Center.
2. **Add a connection** of the kind **AWS Identity Center** with that address, that region, and the region where AWS programs work.
3. Press **Sign in to AWS** on its page, open the page of AWS, and allow the request only if it shows the same code.
4. **Choose the account and the permission set,** then press **Check**. It asks for keys once, which nobody gets.
5. **Give it to sessions,** best as "Fetched by AWS programs". In a session, `aws sts get-caller-identity` names the permission set and the person.

The login is renewed by itself until the session in the access portal ends, which its administrator sets. Then turns start without the connection and say so, until somebody signs in again. With **Sessions need this connection** they do not start.

### A private network

Machines of sessions can join a WireGuard server ([decision 0043](../architecture/decisions/0043-private-networks.md)). For now only those of AWS EC2.

1. Add a connection of the kind **Private network**: the public address and UDP port of the server, its public key (`wg show wg0 public-key`), the private ranges that machines may reach, and the first of the addresses that they get.
2. Copy the block of `[Peer]` entries from the page of the connection into the configuration of the server, and reload it: `wg syncconf wg0 <(wg-quick strip wg0)`. The server has to forward the ranges, and its firewall has to let UDP through to the port.
3. Press **Check**. It says whether the server answers a machine's key. Whether the ranges are reached shows only from a machine.
4. **Give it to sessions**, for all of them or for those that choose it. With **Do not run turns without it**, or **Sessions need this connection** on its page, a turn fails with the reason when the machine could not join.

The panel of a session shows the state under **Private networks**, and **Try again** when it failed.

The gate starts a real Vault for its integration tests, and two containers that join each other over WireGuard (`vpn-server`, `vpn-machine`; they need a kernel with WireGuard, which every current Linux has). Without `TEST_VPN_SERVER` and `TEST_VPN_MACHINE` those tests are skipped. To run those tests in another way, set `TEST_VAULT_ADDR` and `TEST_VAULT_TOKEN`; without them they are skipped.

## Real harnesses

Name them in `YOKE_ENABLED_HARNESSES`, for example `fake,claude-code`. A session with a real harness needs a harness account, added in the web app under **Settings**, **Harness accounts**, or with `POST /api/v1/orgs/<org>/harness-accounts`. Its credential depends on the mode:

| Harness | `api_key` | `subscription_stored`, personal accounts only |
| --- | --- | --- |
| `claude-code` | Anthropic API key | the token that `claude setup-token` prints |
| `codex` | OpenAI API key | the content of `~/.codex/auth.json` |
| `antigravity` | Gemini API key | signing in (below), or the content of `~/.gemini/antigravity-cli/antigravity-oauth-token-unified` |

**Signing in to Antigravity** runs Google's program in a service of its own ([decision 0032](../architecture/decisions/0032-harness-sign-in.md)). The hosted stack has it. The development stack starts it only when asked, because its image downloads the program (about 125 MB):

```sh
export YOKE_SIGN_IN_URL=http://sign-in:8082 YOKE_SIGN_IN_TOKEN=$(openssl rand -hex 24)
podman compose --profile sign-in up -d --build
```

The tests need neither: they use stand-ins for the program and for Google.

`YOKE_ALLOW_STORED_SUBSCRIPTIONS` turns the second kind on or off. In development, `YOKE_DEV_TURN_ENV` can hold a login instead of an account.

The default stack does not contain the CLIs. To run Claude Code and Codex with the local provider, on this machine and without a cloud account, add an override. It builds a worker image with the pinned CLIs on top of the product image:

```sh
podman compose build migrate
podman compose -f compose.yaml -f deploy/compose/harness-local.yaml build worker
podman compose -f compose.yaml -f deploy/compose/harness-local.yaml up -d
```

The local provider does not isolate: the agent runs as a process in the worker container. Use it for development only. `e2e/run.sh --live-harness` tests this setup, see [testing.md](testing.md).

## Provider profiles

An admin adds a provider profile in the web app under **Settings**, **Compute providers**: its kind, its settings, a check that creates nothing, and turning it on. The same over the API: `POST /api/v1/orgs/<org>/provider-profiles`, `POST …/<id>/validate`, `POST …/<id>/enable`. The local provider needs nothing more.

**Rename** on the page of a profile changes its name only. Sessions and reports show the new one at once; the line "Moved from … to …" in an old conversation, and the audit log, keep the name of then. Over the API: `PATCH …/<id>` with `{"name": "…"}`.

**Edit note** (or **Add a note**) on the same page says what the provider is good for, in up to 200 characters: "For heavy builds. Costs more while it runs." A new profile can have one from the start. People read it below the name wherever they choose a provider: for a new session, when a session moves, in a webhook, and in the settings for the default and the allowed profiles. The size of the machine and the region stand below it, as far as the configuration says them, so the note need not. Over the API: `PATCH …/<id>` with `{"note": "…"}`, or `null` to remove it.

**Delete** on the page of a profile removes it, unless a machine, a turn, a webhook or a setting still needs it. If it had machines, keep its credentials valid at the provider until it is gone from the list ([decision 0046](../architecture/decisions/0046-removing-provider-profiles.md)).

Daytona, EC2 and Railway need two things from the installation. The check of a profile fails and says so when one is missing:

- **A platform ID.** `YOKE_PLATFORM_ID`, the same for the api and the worker, marks this installation's machines.
- **A public address.** Machines at a cloud provider connect back to `YOKE_CONTROL_PLANE_URL` and `YOKE_GATEWAY_URL`, and to `YOKE_API_INSTANCE_URL` if it is set. The defaults of the local stack are names inside Compose, so a stack on your computer cannot use these providers. Use the hosted control plane, see [hosted.md](hosted.md), which also says what a profile needs for real harnesses. The check judges how the addresses are written (`localhost`, a name without a dot, a private address and the like fail) and connects to nothing, so it does not notice a firewall. Private addresses fail even where a VPC would lead to them.

After changing any of these, restart the api and the worker and validate the profile again.

With one enabled profile there is nothing to choose. With several, set **Default provider profile** under **Rules and limits**, for the organization or a project: sessions that name none start there, also those of the API and of webhooks. Without a default they are refused, except that a development stack uses its local profile.

| `kind` | `config` | `credentials` |
| --- | --- | --- |
| `daytona` | all optional: `region`, `image`, `cpu`, `cpuMax`, `memoryMib`, `memoryMaxMib`, `diskMib`, `diskMaxMib`, `harnesses` | `apiKey` |
| `aws-ec2` | `region`; optional `instanceType` (`t3.small`), `imageId` (newest Ubuntu 26.04), `subnetId` (default VPC), `volumeGib` (16), `harnesses` | `accessKeyId`, `secretAccessKey`, optional `sessionToken` |
| `railway` | `projectId`; optional `environment` (`production`) or `environmentId`, `region`, `image`, `cpu`, `memoryMib`, `harnesses` | `token` |

`harnesses` lists CLIs to install on every new machine, as in `[{"kind": "codex", "version": "0.179.0"}]`. The version `latest` takes the newest release when the machine is made, which is not tested with the platform; the worker's log line `runtime started` names what was installed. In the web app that is the switch **Always latest**, off by default; a new profile there starts with the supported versions (`SUPPORTED_HARNESS_VERSIONS` in `packages/contracts`), and a CLI whose field is empty is not installed.

```json
{
  "kind": "aws-ec2",
  "name": "EC2 Ireland",
  "config": { "region": "eu-west-1", "instanceType": "t3.small" },
  "credentials": { "accessKeyId": "…", "secretAccessKey": "…" }
}
```

### The size of machines

A new size is a new version of the profile. It applies to sessions that are created after that version was enabled. Existing sessions keep the version that they were created with, also when they get a new machine.

| Provider | Fields | Without them |
| --- | --- | --- |
| Daytona | `cpu`, `memoryMib`, `diskMib`: guaranteed, and paid for while the machine runs. `cpuMax`, `memoryMaxMib`, `diskMaxMib`: what it may use, paid for as used. One core is two vCPU | 1 core and 2048 MiB guaranteed; at most 16 cores, the most memory that Daytona gives, and 256 GiB of disk |
| AWS EC2 | `instanceType` decides CPU and memory, `volumeGib` (8 to 1000) the disk, which also costs money while the machine is stopped | `t3.small`, 16 GiB |
| Railway | `cpu` (vCPU), `memoryMib`. The disk cannot be chosen | The defaults of the plan |

- **Limits.** The check of a profile names what exceeds the limits of the account at Daytona and Railway. AWS says it only when the first machine is made: the plan can exclude a type, and a quota limits the processors of all running instances together. Such a refusal is the error of the message and names the limit.
- **Most is not always there.** What is above the guaranteed part at Daytona depends on the room on the computer that the machine runs on. Machines of Daytona and Railway show little memory at first (`free`, `/proc/meminfo`) and get more as they use it, up to their limit.
- **Where it is shown.** The panel of a session, under **Details**, has the size of its machine. Where people choose a provider they see what the profile sets, such as "2 to 32 vCPU", or "from 2 vCPU" when no maximum is set.

**AWS EC2.** Use an IAM user of its own, limited to EC2. It needs `RunInstances`, `StartInstances`, `StopInstances`, `TerminateInstances`, `CreateTags`, `DeleteVolume`, `DeleteNetworkInterface`, `CreateSecurityGroup`, `DeleteSecurityGroup`, `AuthorizeSecurityGroupIngress`, `RevokeSecurityGroupIngress`, and `Describe` for instances, instance types, images, volumes, network interfaces, security groups, subnets and VPCs. A `sessionToken` expires and is not renewed, so it is for tests. The check does not notice a type that the account's plan excludes, such as `t3.medium` on the free plan: AWS refuses that when the first machine is made.

- **How the worker gets in.** The security group of a machine lets nothing in. While the worker starts the runtime or changes the deadline, it opens port 22 for its own public address and closes it again. The subnet must therefore give machines a public address, and the worker's address must not change in between. A worker that is killed in that time leaves the rule in place until the job is repeated or the machine is destroyed; logging in still needs the key.
- **Keys.** The login and host keys of each machine are derived from `YOKE_SECRETS_KEK`; AWS never has them as a key pair. The user data holds the machine's host key, which programs in the machine can read, but no credential of the platform. Before you remove an old key from `YOKE_SECRETS_KEKS`, end the machines that were made with it: nobody can start a runtime in them any more.
- **Backstop.** EC2 has no lifetime limit. A timer in each machine shuts it down five minutes after its deadline, and AWS then terminates it. It does not help when the machine is stopped or hangs, or when somebody with root rights in it removes the timer. Stopped machines are removed by the worker only, and their disks cost money until then.

**Railway.** Use a workspace token and an empty project.

- Sandboxes cannot be paused, so an idle one is ended.
- Railway destroys a sandbox that saw no call to its API for the session's lifetime plus five minutes. Work inside does not count, but the worker restarts that timer regularly.
- The trial plan allows 2 vCPU and 2 GB (1907 MiB) for each sandbox and 10 running ones in an environment.

## Start a chat

**New chat** in the sidebar ([navigation.md](../product/navigation.md)), or Alt+Shift+N (⌥⇧N on a Mac) on any page of an organization, opens a page with only a composer. Type and press Enter: the session is created and the answer appears in it.

Everything the session starts with is chosen already: the choice of the person's last session while it is still possible, then the default of the settings, then the first that works. The composer has who does the work: one control for the harness, its account, model and reasoning effort, then the permission mode, and for a subscription a gauge that opens the limits of its plan. In its menu, harnesses are at the top and only the models scroll; the effort, more models and the account are rows below them, each with a menu of its own. The button shows the effort after the model, unless only the harness knows it. The line below it has where the session runs and what it can reach: repositories, compute provider, connectors, skills, plugins, connections when the project offers optional ones, and the project when there is more than one. The session is named after the first line of its message and can be renamed in its header. The limits that apply are in the panel of the session, under **Details**. On a narrow screen that line scrolls sideways. What is missing can be added there: choosing a harness without an account opens the form for one, and an admin can create a project.

The last choices are kept in the browser, per person and organization. Repositories, connectors and connections belong to one chat and are not kept. Unsent text is kept while the page stays open.

## Settings

`packages/domain/src/settings.ts` lists every setting with its scopes, limits and when a change takes effect. The most specific scope wins: session, user, project, organization, platform. A higher scope can lock a value or cap it. Settings are shown in the API and in their history, so they must never hold a secret.

In the web app they are under **Settings**, **Rules and limits**: for the organization, a project or yourself, and for the platform when you are one of its administrators. The forms are made from the registry, so a new setting needs no page. A change is previewed before it is saved, and **History** lists the changes with who made them and rolls back to before or after any of them, once it has shown what the API says that would change. **Usage** compares machine hours and sessions at once with their limits. The number of sessions is `busySessions` of the usage response, which is what the quotas count; everybody sees it for the whole organization and for themselves.

- `GET`, `PUT /api/v1/orgs/<org>/settings`, `POST …/settings/preview`, `GET …/settings/history`, `POST …/settings/rollback` and `POST …/settings/rollback/preview` serve organizations, projects and a user's own values.
- `/api/v1/platform/settings` has the same routes for the whole installation. Only the people in `YOKE_PLATFORM_ADMINS` may use them, by the email address in their account, so use an identity provider that verifies addresses. A restart applies a changed list.
- `YOKE_IDLE_TIMEOUT_SECONDS`, `YOKE_MAX_LIFETIME_SECONDS`, `YOKE_APPROVAL_TIMEOUT_SECONDS`, `YOKE_RESTORE_BUDGET_CHARS` (1,000 to 1,000,000), `YOKE_ENABLED_HARNESSES` and `YOKE_ALLOW_STORED_SUBSCRIPTIONS` on the api are the platform's defaults. A value stored for the platform wins over them, but cannot add a harness or allow stored subscriptions.

A session keeps the values it was created with. What applies to running sessions too is said with each setting. Machine hours count while a machine is not paused, by calendar month in UTC.

**Settings**, **Members** lists who belongs to the organization. Administrators change roles, remove people and invite there.

Invitations (`POST …/invitations`) send no email. They are accepted when somebody signs in with that address and the identity provider says that it is verified. They expire after `invitation.lifetimeDays` (14, at most 90); then the address can be invited again.

## Terminals and ports

The Terminal button in a session's header opens a shell on its machine. It works in the Compose stack with the local provider. The menu in the bar of the terminal has everything it can do, with the keys for it.

- **The number beside "Connected"** is the time to the machine and back. When it is long enough to notice, keys are shown dimmed until the machine echoes them. "Show keys before the echo" turns that on or off for good.
- **When the connection breaks,** the shell waits for 10 minutes and the terminal comes back by itself. So it does when you reload the page, leave it or hide the terminal. Closing the terminal ends the shell.
- **Several terminals:** **New terminal** adds one beside the others. The arrow keys move between their tabs, Delete closes one.
- **While the machine sleeps or starts** the terminal says so, and connects when the machine runs.
- **Screen reader support** gives the text of the screen to a screen reader. It is only drawn otherwise. These choices are kept in the browser.
- The machine needs `script` (util-linux) and `stty`. Debian and Ubuntu images have both; the development image installs `util-linux-misc`. Without them the runtime reports that it offers ports only.
- `YOKE_API_INSTANCE_URL`: with several api processes, the address at which machines reach this one. Empty: the address of the control plane.
- `YOKE_ACCESS_IDLE_TIMEOUT_SECONDS` (1800) ends connections that carry nothing.
- Who may open what, and for how long, are settings (`access.*`) under "Rules and limits".
- **Ports:** a server that starts on the machine is announced in the conversation and listed under **Access** in the panel of the session, with a button to open it in a new tab. The server has to listen on a loopback address or on all of them, and speak HTTP. When the server stops, its port leaves the list: at once if nobody opened it, otherwise after 30 seconds, in which a restart keeps its address. **Add a port** opens one by its number, which stays until you close it and says when nothing listens. A public port becomes private when its server is gone for 30 seconds. The menu of an open port has a QR code for a phone, the command to use it on your own computer, and **Make it public**, which an admin has to allow first (**Rules and limits**, `access.publicPortsEnabled`).
- **Your own editor:** **Open in editor** in the header of a session starts VS Code, if it is there with its Remote - SSH extension, in the directory of the session. **Access** in the panel of the session has the plain `ssh` command. For programs that you set up once, add a key under **Settings → SSH keys** and log in with the ID of the session: `ssh -p 2222 <session ID>@localhost`. `access.sshNamesEnabled` under **Rules and limits** turns off the way without a key.
- `YOKE_SSH_URL` is the address that people are given for it, `ssh://localhost:2222` in the Compose stack. Empty: no SSH.
- `YOKE_PORTS_URL` is the address below which each page gets a host name. The Compose stack uses `http://ports.localhost:8080`, the published port of the api: Chrome, Edge and Firefox find every name below `localhost` on your computer; Safari may need an entry in `/etc/hosts`. Empty: no pages.
- The routes are described in [../architecture/api.md](../architecture/api.md#open-a-terminal-or-a-port).

## Desktop

The Desktop button in a session's header shows the screen of its machine ([ADR 0040](../architecture/decisions/0040-desktop-of-a-machine.md)). It works in the Compose stack with the local provider, whose image (`localhost/yoke-plane-local-machine`, the target `machine` of `Containerfile.dev`) has the programs, but no browser.

- **On other machines** they are installed on the first request from Desktop, a browser link or `agent-browser`. **Desktop** in the provider profile changes that to "with every machine" or "never".

  | Machine | From the distribution | Beside it |
  | --- | --- | --- |
  | Debian, Ubuntu (`apt-get`) | `tigervnc-standalone-server`, `tigervnc-common`, `jwm`, `xterm`, `fonts-dejavu-core`; on Debian `chromium`; `ca-certificates`, and `curl` where there is neither that nor `wget` | On Ubuntu Google Chrome 159 (under Google's terms), where Chromium's sandbox does not work Firefox ESR, and agent-browser 0.45.1, versions and SHA-256 in `packages/compute-adapters/src/desktop-install.ts` |
  | Alpine (local provider) | `tigervnc`, `jwm`, `xterm`, `font-dejavu`, in the image | nothing |
  | Others | An image that has `Xvnc`, `jwm` and `xterm` works | Control needs `chromium` or `google-chrome-stable`, glibc, tar and curl or wget on x64 or arm64 |

- **On the machine:** `/run/yoke-desktop/state` says how far it is and `/run/yoke-desktop/log` has the output and the times of the installation.
- **Shared browser.** On supported isolated machines with Desktop enabled, use `agent-browser open https://example.com`, then `agent-browser snapshot -i`. Open **Desktop** to see or operate the same browser. Run `agent-browser tab` to list tabs and `agent-browser tab t1` to select the tab with ID `t1`. The first request can take several minutes to install the software. A command that waited for 90 seconds ends with code 75 and says to run it again; the installation goes on. Check `/run/yoke-desktop/browser` for installation progress. Do not run `agent-browser install`.
- **Sign-in.** The agent can see and use signed-in tabs. Only sign in to accounts you intend to share with the session. The Browser button and OAuth links from programs using `BROWSER` use this same browser. Some sites may still refuse the agent, or ask for a person, after you have signed in. If a command prints a link, leave the command running and paste the link into that browser. A callback to `127.0.0.1` goes to the machine running the browser.
- **Links.** `xdg-open`, `sensible-browser`, `python3 -m webbrowser` and `$BROWSER` open a page in that browser from a terminal tab, over SSH and from the agent, and return at once.
- **Take control** makes the browser commands of the agent wait until **Hand back** or until you close the desktop. When the agent needs you, for a sign-in for example, the conversation says so. Press **Done** or **Hand back** when you have done it. The setting **Agents use the browser of the desktop** turns all of this off for agents.
- **Check it with real browsers:** `e2e/desktop-browser.sh debian` and `e2e/desktop-browser.sh ubuntu`, with `firefox` after it for a machine from before. Each downloads about 400 MB and takes two minutes. CI does not run them.
- **Keys:** F6 leaves the desktop. Ctrl+V (Cmd+V) gives it your clipboard and pastes; in its terminal, select to copy. Where your browser refuses its clipboard, a field to paste into opens. **More** has the keys that your browser keeps for itself (Esc, Alt+Tab, Ctrl+T, Ctrl+W, Ctrl+Alt+Del). In full screen, browsers that can do it pass them on.
- **Touch:** tap to click, hold for the other button, drag two fingers to scroll. The keyboard button brings up the keyboard of a phone.
- **More** also has the size (as large as the panel, fitted, or 100%), the quality of the picture, watching only, and a window of its own.
- **The agent** has the desktop from the next turn on. The scripted harness opens a window there with `/show #336699`.
- **A picture of it** goes into your next message with the camera button.

## Connectors

A connector is an MCP server, reached over Streamable HTTP or run as a command (`stdio`). Add one under Settings, Connectors: who can use it, its address, how it signs in, its name, your credential, and a first refresh that lists its tools. Members can add personal connectors; shared ones need an admin. Every member adds a credential of their own to a shared connector, unless it was set up with one for the organization.

Choose the connectors of a session below the message when you start it, or later under **Connectors** in the panel of the session, to the right of the chat. The rules for each tool (allow, ask, deny) are on the page of the connector.

**Rename** is on its page and in the menu of its row in the list, for whoever may change it. It changes the name that people see. The short name, with which agents call the tools, stays as it was when the connector was added, so sign-ins, rules, sessions and running turns go on ([decision 0012](../architecture/decisions/0012-connector-gateway.md#amendment-of-2027-01-02-two-names-and-only-one-of-them-changes)). Over the API it is `PATCH …/connectors/<id>` with `displayName`.

The same over the API: register at `/api/v1/orgs/<org>/connectors`, `PUT …/credential`, `POST …/refresh`, then name it in `connectorIds` of a session.

The agent sees one MCP server called `yoke`, the gateway, with tools named `<connector>__<tool>`. The gateway checks access and policy for every call, asks for approval, and adds the credential of the session's owner. The machine never gets that credential.

**Servers that admit only official clients** can be reached by the harness itself, see [Connectors that the harness connects to](../product/harness-connectors.md). That needs the sign-in service ([below](#real-harnesses) how to start it) and the setting `connector.allowHarness`.

**Signing in with OAuth.** Choose OAuth in the setup of the connector. Each person signs in at the connector's server, or an admin once for everybody when the connector shares one credential. The platform finds that server by itself and registers there if it can. If it cannot, the setup asks for a client: make one at the server with the redirect address `<YOKE_PUBLIC_URL>/oauth/connectors/callback`, which the page shows, and enter its ID and secret there or later under **OAuth client** on the page of the connector (`PUT …/connectors/<id>/oauth`). `YOKE_PUBLIC_URL` therefore has to be the address in people's browsers, and a proxy in front of the product must forward `/oauth/` to the api, as the `web` image does. If the address changes, remove the old client at the server and choose **Register automatically** under **Change client**. The gateway renews tokens. When that is not possible any more, calls are refused until the person signs in again.

Two settings are on in development and off elsewhere:

- `YOKE_ALLOW_STDIO_CONNECTORS`: commands entered by admins run on the gateway's host as the gateway's user. They get `PATH`, an empty `HOME` and the variables of the connector, but they are not sandboxed.
- `YOKE_ALLOW_PRIVATE_CONNECTORS`: connectors may use `http://` and private addresses.

`YOKE_GATEWAY_URL` is the gateway's address as session machines reach it. It gets a token in its query (`?token=…`), so a proxy in front of the gateway must not log query strings.

To try it with the fake harness, send `/tool yoke <connector>__<tool> {"some":"argument"}`.

## Git hosts

[The guide](../product/git.md) has the steps for people and administrators. For development:

- The api takes the App of the installation from `YOKE_GITHUB_APP_SLUG`, `YOKE_GITHUB_APP_CLIENT_ID` and `YOKE_GITHUB_APP_CLIENT_SECRET`, all or none. The callback of the local stack is `http://127.0.0.1:5173/oauth/git/callback`.
- `YOKE_GITHUB_URL` and `YOKE_GITHUB_API_URL` name another host, for example the fake one. `YOKE_GITLAB_URL` and `YOKE_GITLAB_API_URL` do the same for GitLab.
- **Without a network:** `packages/testing/src/git-host.ts` is a git host with people, Apps, tokens, pull requests, the parts of the REST APIs of GitHub and GitLab that are used, and git over HTTP with sign-in. Unit, integration and end-to-end tests use it; it needs `git`, which the development image has.
- A public repository works in the local stack without anything: `{"repository": {"url": "https://github.com/octocat/Hello-World"}}`.
- Machines need git. The bootstrap installs it with `apt-get`, `dnf` or `apk` when an image has none, which took 35 seconds on a plain Ubuntu 24.04. Put it into images of your own. If that fails, the machine works and only a clone says that git is missing.
- To try a session with the fake harness, `/read <path>` answers with a file of the working directory, and `/write <path> <text>` makes one to commit.

## API, webhooks and events

[The API guide](../product/api.md) shows how programs use the product. In the Compose stack the api is at `http://127.0.0.1:8080`. For the operator:

- `YOKE_API_TOKEN_RATE_PER_MINUTE` (300) and `YOKE_API_ORGANIZATION_RATE_PER_MINUTE` (1200) limit requests with API tokens. The counts are in PostgreSQL, so they hold for all replicas together. Requests with an unknown token or a wrong webhook signature are not counted; limit those by address in the proxy.
- The settings `api.tokensEnabled` and `api.maxTokenLifetimeDays` (365) decide about tokens for each organization.
- `YOKE_ALLOW_PRIVATE_CONNECTORS` on the api and the worker also allows events to go to `http://` and private addresses. It must stay off in production: whoever may add a subscription could otherwise send requests to internal services.
- `YOKE_EVENT_DELIVERY_CONCURRENCY` (5) and `YOKE_EVENT_DELIVERY_TIMEOUT_SECONDS` (10) are for sending events. The worker does this beside its other jobs, so a slow receiver delays no turn.
- Records of received webhooks and sent events are deleted after 30 days.
- A proxy in front of the product must forward `/hooks/` and `/mcp/` to the api as well, as the `web` image and the development server do.

## Dependencies and formatting

Edit the relevant `package.json` (shared versions are in `pnpm-workspace.yaml`), then update the lockfile and rebuild:

```sh
podman run --rm --user 0 -v "$PWD":/repo:z -w /repo localhost/yoke-plane-product:dev pnpm install --lockfile-only --store-dir /tmp/store
podman compose up -d --build
```

Format the sources:

```sh
podman run --rm --user 0 -v "$PWD":/repo:z -w /repo localhost/yoke-plane-product:dev prettier --write .
```

## Production images

`APP` is `api`, `worker`, `gateway`, `sign-in`, `runtime`, `web` or `db` (runs the migrations). `proxy` and `idp` belong to the [hosted stack](hosted.md).

```sh
podman build -f deploy/containers/Containerfile.prod --build-arg APP=api -t yoke-api .
```
