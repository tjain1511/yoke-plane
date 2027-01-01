# The hosted control plane

One machine on the internet that session machines at Daytona, EC2 and Railway can reach ([decision 0020](../architecture/decisions/0020-single-instance-hosted-control-plane.md)). It is for verification with real providers, not for a shared production.

`deploy/compose/hosted.yaml` runs PostgreSQL, api, worker, gateway, sign-in, web, Dex and Caddy as rootless containers of the user `yoke`. Caddy has the published ports, except for the one for SSH, which the api has. `migrate` and `setup` run once at each start: the second makes the first organization and its owner.

## The machine

| | |
| --- | --- |
| System | Ubuntu 26.04 LTS, amd64. `install.sh` was tried on this release only |
| Size | 2 vCPU and 8 GiB, for example `m7i-flex.large`. The idle stack takes about 300 MB (measured on arm64); the size is for building the images on the machine, whose need was not measured; it was enough. An account on the free plan refuses some types: ours refused `t3.medium` |
| Disk | 30 GiB gp3, encrypted |
| Address | An Elastic IP. Without one the address, and with it the `sslip.io` name, changes when the machine is stopped |
| Instance profile | None. Programs on the machine could use its rights |
| Metadata service | IMDSv2 required |

Security group, inbound:

| Port | From | Why |
| --- | --- | --- |
| 443/tcp | anywhere | People, session machines, webhooks |
| 80/tcp | anywhere | Let's Encrypt checks the name here; everything else is sent on to 443 |
| 2222/tcp | anywhere, or the addresses of your people | SSH and editors to session machines (`ssh`, SFTP, VS Code). Without it everything else works |
| 22/tcp | your address only | Installation |

Outbound everything: container registries, npm, Let's Encrypt, the providers, port 22 of session machines on EC2.

## Install

On your computer, from the repository:

```sh
deploy/hosted/bundle.sh develop yoke-hosted.tar.gz
scp yoke-hosted.tar.gz deploy/hosted/install.sh ubuntu@<address>:
```

On the machine:

```sh
sudo YOKE_PUBLIC_HOST=<address with dashes>.sslip.io sh install.sh yoke-hosted.tar.gz
```

It installs Podman, makes the user, the settings and the secrets, builds the images, starts everything and waits until `https://<host>/api/readyz` answers with a trusted certificate. **The administrator's password is printed once, at the end.** Only its bcrypt hash is kept.

| Variable | Default | |
| --- | --- | --- |
| `YOKE_PUBLIC_HOST` | required the first time | Must lead to the machine before you start |
| `YOKE_ADMIN_EMAIL` | `admin@example.test` | Signs in, owns the organization, and may change platform settings |
| `YOKE_ORGANIZATION` | `main` | Short name of the first organization. Has no effect later |
| `YOKE_ENABLED_HARNESSES` | `claude-code,codex,antigravity` | An installation from before Antigravity was in the default keeps what it has: name all three once, as below |
| `YOKE_ALLOW_STORED_SUBSCRIPTIONS` | `false` | `true` lets people store the login of a subscription as a personal account. Read [decision 0008](../architecture/decisions/0008-harness-auth-modes.md) first: vendors restrict this |
| `YOKE_ACME_CA` | Let's Encrypt | `https://acme-staging-v02.api.letsencrypt.org/directory` for rehearsals. Nobody trusts its certificates, so the wait at the end fails and session machines do not connect |
| `YOKE_TLS` | `acme` | `internal` for tests without the internet |
| `YOKE_WAIT_SECONDS` | `300` | How long to wait at the end |
| `YOKE_MACHINE_WAIT_SECONDS` | `90` | How long an upgrade waits at most for machines that are starting. `0` does not wait |

For the GitHub App of the installation add `YOKE_GITHUB_APP_SLUG`, `YOKE_GITHUB_APP_CLIENT_ID` and `YOKE_GITHUB_APP_CLIENT_SECRET` to `/var/lib/yoke/hosted.env` and run `sudo yoke-hosted up -d api`. Its callback URL is `https://<host>/oauth/git/callback`; [the guide](../product/git.md) has the other values. Administrators can also enter an App for their organization in the web app, without touching the machine.

They are kept in `/var/lib/yoke/hosted.env` (mode 600) with the generated secrets. Other variables of `hosted.yaml`, such as `YOKE_LOG_LEVEL`, can be added there.

Every public address comes from `YOKE_PUBLIC_HOST`: the web app and the allowed `Origin`, Dex's issuer and redirect, the address that runtimes dial (`YOKE_CONTROL_PLANE_URL`), and the gateway (`https://<host>/gateway`).

## Operate

`yoke-hosted` is Compose for this stack:

```sh
sudo yoke-hosted ps
sudo yoke-hosted logs -f api worker
sudo yoke-hosted exec api node -e 'fetch("http://127.0.0.1:8080/metrics", { headers: { authorization: `Bearer ${process.env.YOKE_METRICS_TOKEN}` } }).then((r) => r.text()).then(console.log)'
```

- **Logs** go to the journal of the machine. `yoke-hosted logs` shows those of the containers that exist now; an upgrade replaces them. For everything since the installation: `sudo journalctl -o cat CONTAINER_NAME=yoke-hosted_api_1`. Before `fix/hosted-logs`, `yoke-hosted logs` printed nothing without saying why.
- **Callers' addresses** are not in the logs. Rootless Podman forwards the ports, so every request seems to come from its own network (`10.89.0.x`).
- **Upgrade:** make a new bundle and run `install.sh` with it. No variables are needed. Data, secrets and certificates stay. It took under three minutes on an `m7i-flex.large`; the stack is down while its containers are replaced. Runtimes reconnect by themselves, but those silent for longer than `YOKE_RUNTIME_SILENCE_SECONDS` (60) while the worker runs are given up; upgrade when no turn is running. With an idle session on Daytona the address was away for 16 seconds, the runtime came back by itself, and the conversation went on (2026-12-29).
- **Machines that start during an upgrade:** before it stops anything, `install.sh` waits up to 90 seconds for them (`deploy/hosted/wait-for-machines.sh`), then says how many are left and goes on. The worker is stopped first and hands back what it had not finished, and the new one continues on the same machine, so the person waits longer but gets no error. Only an upgrade that takes longer than `YOKE_BOOT_TIMEOUT_SECONDS` (300) from the start of the machine still ends it; the message then gets a new machine by itself. An upgrade *from* a version before this one cannot continue a start that it interrupts.
- **Change a setting or the host name:** run `install.sh` again with that variable. After a new host name, machines that are running cannot find the control plane any more: end the sessions first.
- **New password:** `sudo sh install.sh --rotate-admin-password yoke-hosted.tar.gz`. Browsers that are signed in stay so for up to 12 hours.
- **Back up:** the database and the settings belong together. Without `YOKE_SECRETS_KEK` the stored credentials cannot be read.

  ```sh
  sudo yoke-hosted exec -T postgres pg_dump -U yoke -Fc yoke > yoke.dump
  sudo cp /var/lib/yoke/hosted.env hosted.env.backup    # secret
  ```

  A snapshot of the disk has both.

  An upgrade makes the dump by itself before it stops the stack, in `/var/backups/yoke/before-upgrade-<time>.dump`, and keeps the five newest. It stops without changing anything when the dump fails. The settings file is not copied there.
- **More people:** see [People who sign in](#people-who-sign-in).
- **Tear down:** end all sessions in the web app and wait until their machines are gone, because nothing else removes them at the provider. Then terminate the instance, and release its address and its security group.

## People who sign in

The product keeps no passwords. People sign in at the identity provider of the stack, and an invitation under **Settings → Members** decides who belongs to an organization. Somebody who signs in without one sees "No organization" and nothing else. An invitation is accepted at the first sign-in with its address; no email is sent, so tell the person.

There are three ways to sign in:

- **The administrator's password**, always. It is also the way in when one of the others is set up wrongly.
- **More people with a password**, for a trial: `YOKE_MEMBER_EMAILS`, addresses separated by commas. They share the administrator's password, or another one whose hash is in `YOKE_MEMBER_PASSWORD_HASH`.
- **Google**, for a team.

### Sign-in with Google

1. In the Google Cloud console, create a project and set up the consent screen. For a Workspace choose **Internal**. For personal accounts choose **External** and add every person as a test user; that list holds 100 people and ends when you publish the app.
2. Create an OAuth client of type **Web application** with the redirect address `https://<host>/dex/callback`.
3. Give its values at an upgrade, or add them to `/var/lib/yoke/hosted.env` and restart:

   ```sh
   sudo YOKE_GOOGLE_CLIENT_ID=<client id> YOKE_GOOGLE_CLIENT_SECRET=<client secret> sh install.sh yoke-hosted.tar.gz
   ```

4. Invite each person with the address of their Google account.

The sign-in page then offers Google and the password. `YOKE_GOOGLE_DOMAINS` (Workspace domains, separated by commas) limits Google to accounts of those domains. **Without it every Google account can sign in**, and only the invitation decides what they reach; personal accounts have no domain, so it has to stay empty for them.

`deploy/hosted/dex.test.sh` starts the identity provider with every combination of these settings; the check of the hosted stack runs it.

## Provider profiles for real harnesses

No image has to be prepared. The worker carries the runtime as one file (`YOKE_RUNTIME_BUNDLE`, `/opt/yoke/runtime/main.mjs` in its image). On every new machine it uploads that file, downloads Node.js 22.24.0 from `nodejs.org` and checks its checksum, and installs the CLIs that the profile lists: Claude Code and Codex with npm, Antigravity from Google's storage, with a checksum (`packages/compute-adapters/src/bootstrap.ts`). Its SSH client for EC2 is a library, so its image needs no other program.

**The profile must list the CLIs**, under "harnesses" in **Settings**, **Compute providers**. A profile with the default image and without them is refused for real harnesses (`packages/domain/src/compatibility.ts`). A new profile in the web app has these versions filled in, the tested ones:

```json
"harnesses": [
  { "kind": "claude-code", "version": "2.1.358" },
  { "kind": "codex", "version": "0.179.0" },
  { "kind": "antigravity", "version": "1.6.6" }
]
```

| Provider | Configuration | Credentials | Image |
| --- | --- | --- | --- |
| Daytona | nothing else is required; set `region`, or each machine may be in another country | `apiKey` | Daytona's default (Debian 13). Your own needs a shell, `setpriv`, `setsid`, `flock`, `tar`, `sha256sum`, and curl or wget |
| AWS EC2 | `region`. The default type is `t3.small` | `accessKeyId`, `secretAccessKey` | Canonical's newest Ubuntu 26.04 server image, found by name. Your own `imageId` must run cloud-init and systemd and have the user `ubuntu` with `sudo` |
| Railway | `projectId`; `environment` if it is not `production` | `token` | Railway's default. Your own needs bash, `useradd`, `gzip` and what Daytona's needs |

**Always latest**, a switch for each CLI and off by default, stores `latest` instead of a version: every new machine then installs the newest release at that time. New releases are not tested with the platform, so one that breaks an adapter breaks new sessions. To go back to the tested version, switch it off in a new version of the profile, then check and enable that. It applies to new machines only: a session whose machine already has a release keeps it. Two machines of one profile can have different versions. The worker's log line `runtime started` names what was installed. A CLI whose field is empty is not installed, and saved profiles stay as they are.

With an image of your own nobody checks whether the CLI is in it. Installing took 3 to 19 seconds for each CLI in the runs of 2026-12-29.

From the first message to the first words of the answer, with a new machine, Claude Code took 20 to 25 seconds on Daytona, 29 to 45 on Railway and 50 to 54 on EC2, where a third to a half is waiting for SSH.

**EC2 and port 22.** For the time of a bootstrap the worker opens port 22 of the machine for its own address, which it asks `checkip.amazonaws.com` for each time (`egressAddress` in `ec2/adapter.ts`). On an instance with an Elastic IP that is this address, also for session machines in the same VPC, because the worker connects to their public address. That worked with both in one default VPC. There is nothing to configure. It would be wrong behind several NAT addresses.

**What is missing or not known:**

- **Antigravity** has run on Daytona, with a real Google account that was signed in through the product; not on EC2 or Railway. Only the versions in `ANTIGRAVITY_RELEASES` (`packages/compute-adapters/src/machine-settings.ts`) and the newest one of Google can be installed. It is 123 MB to download and 355 MB on disk, and needs an image with glibc, `sha512sum` and `tar`; the default images have that. Whether Google keeps old versions is not known.
- There is no prepared image, so every start depends on `nodejs.org` and `registry.npmjs.org`.
- Codex has run on Daytona only, Claude Code on all three. The default images have `script` and `stty` for the terminal, and a first process that collects the helper Codex leaves behind. An image of your own needs both.
- A connector was called from machines on Daytona and EC2, with Claude Code and a public server without sign-in only. Ports work on all three providers, through the API.
- After a pause on Daytona the first words took 6.5 and 7.0 seconds: about 2.5 until the runtime is connected again, the rest is the CLI.

## Antigravity with your own subscription

Check Google's terms for stored subscription logins first; storing them is off by default. See [decision 0032](../architecture/decisions/0032-harness-sign-in.md).

1. Upgrade with a new bundle and turn it on. Both variables are kept for later runs:

   ```sh
   sudo YOKE_ENABLED_HARNESSES=claude-code,codex,antigravity YOKE_ALLOW_STORED_SUBSCRIPTIONS=true \
     sh install.sh yoke-hosted.tar.gz
   ```

   If somebody saved **Harnesses** under **Settings** for the platform or an organization, that value wins: add Antigravity there too.
2. **Settings → Compute providers →** your profile, **New version**: enter `1.6.6` as **Antigravity version**, or turn on **Always latest** for it. A new profile has it filled in. Save, check the new version and turn it on. Only new machines have it.
3. **Settings → Harness accounts → Add account**, Antigravity, a label, **Sign in with Antigravity**. Open Google's page from there, sign in, copy the code that it shows at the end, and paste it. There are five minutes for that, because Google's program waits no longer; after that, start again.
4. **New chat**, choose Antigravity, and send a message.

The sign-in runs in the container `sign-in`, which has no key and no database, and which only the api reaches. `sudo yoke-hosted logs sign-in` says how each one ended, without the code or the login. The same container reads the limits of an Antigravity plan when somebody opens them.

**Taking the access back:** removing the account deletes the login here, but Google still accepts copies of it. End it at [myaccount.google.com/connections](https://myaccount.google.com/connections).

## What to be aware of

- **One machine.** No replica and no failover. A lost disk is lost data, except for backups.
- **Root on it reads everything:** the encryption key is in `hosted.env` and in the environment of the containers.
- **One password** protects it, without a second factor or a lock after failed attempts. It has 128 random bits. Do not replace it with a chosen one.
- **`sslip.io`** answers for the name. If it fails or lies, people and machines go elsewhere; the certificate stops them only as long as nobody else gets one for that name. Use a name of your own for anything that lasts.
- **Let's Encrypt** limits certificates per name and per domain, and `sslip.io` is shared with strangers. The certificate is in the volume `proxy-data`; do not delete it without need. Names with certificates are public, so expect scanners at once.
- **Pages of ports** get names below `ports-<your host>` (`YOKE_PORTS_HOST`). With `sslip.io` these lead to the machine by themselves. With a name of your own, add one DNS record: `*.ports-<your host>` to the same address, or choose another name with `YOKE_PORTS_HOST=<name>` when you run `install.sh`, best below a domain that has nothing else. Each page gets its certificate at the first visit, which takes some seconds. Let's Encrypt gives 50 new ones a week for a registered domain. `sslip.io` is not on the public suffix list, so it counts as one domain with everybody who uses it: a new page can fail to get a certificate through no fault of yours.
- **`/metrics`** is refused by the proxy, and the services want `YOKE_METRICS_TOKEN` besides.
- The scripted harness ("Scripted (development)") does not exist here: it is in no list, form or setting, and no session, account or webhook can be made for it, unless `YOKE_ENABLED_HARNESSES` names `fake`. An installation from before needs only the upgrade: a stored setting that still names it no longer counts, and its old sessions stay readable.
- Commands as connectors, private addresses for connectors and secret sources, and the local provider are off.

## Check it with a real provider

```sh
YOKE_HOSTED_URL=https://<host> YOKE_HOSTED_PASSWORD_FILE=<file> e2e/hosted-live.sh daytona
```

Billable, a few cents at most and some turns of your plan. It needs the development image, `.env.live` ([testing.md](testing.md#live-tests)) and an installation that allows stored subscriptions. It takes `aws-ec2`, `railway` and, as a second word, `codex`; `HOSTED_IDLE=0` waits for the pause as well; the script lists this and the checks of a connector, a port and an upgrade. It signs in as the owner, stores the credentials there as the settings pages do, runs one session with a terminal, ends it and waits until its machine is gone. Look at the provider's own list afterwards. The harness account is removed at the end; the provider profile stays, with its credentials: disable it, and rotate the key if the installation should not keep it.

`HOSTED_CHECK=features` runs another session instead, with about seven short turns: the permission modes, another model, tokens and limits, and a public repository. `HOSTED_MOVE_TO=aws-ec2` also moves it there and back. Its profiles are called `features …` and are disabled at the end. The page for a new session is checked with `node hosted.mjs sign-in` and `node hosted.mjs new-chat <label of an account>` in the image of `e2e/gallery`; give the new container some seconds before Chromium starts.

`HOSTED_CHECK=private-repository HOSTED_REPOSITORY=<owner>/<name> HOSTED_REPOSITORY_REF=<branch>` clones a private repository with the fine-grained token `GITHUB_ACCESS_TOKEN` of `.env.live`, and only reads at GitHub: one short turn, or two with `HOSTED_IDLE=0`, which also waits for a pause. It searches the machine for a token, fetches in the terminal, and disconnects the account while the session is open. For about a second it sets **Owners of repositories** of the organization to a name that does not match, so sessions with repositories of other people are refused then. It stops when the person already has a git account there.

`HOSTED_CHECK=experience HOSTED_ACCOUNT=<label> HOSTED_PICTURES=<directory> YOKE_IMAGE_TAG=<tag>` checks in Chromium what a person sees of one session, with `claude-code` (four short turns) or `codex` (two). With both harnesses: pictures that the model has to describe, the effort, and the details beside the chat. With Claude Code also: refused files, the sidebar and all sessions, the changes in a public repository with a local commit, a phone's width, the brand, and a budget for the project. It needs the image `yoke-plane-visual` (`podman build -t localhost/yoke-plane-visual:<tag> e2e/gallery`), an account and a profile that are there already (`HOSTED_PROFILE`, by default the one of `HOSTED_CHECK=features`), and passes on no credential but the password, except to the steps `profile-…`. A profile that was disabled is disabled again. For a few minutes the project of the session has a budget of $0.01 for turns with API keys, so **do not run it where such turns matter**. `HOSTED_CONNECTOR_URL` adds a connector for the run. It never pushes, and no git account is involved.

`HOSTED_STEPS=chat,limits,terminal,activity` with `HOSTED_CHECK=experience` takes those steps instead, in one session: the message box, the moving pictures and the tokens of a turn (one turn); the limits; a terminal at a real distance, with a lost network; and two subagents beside a background command, then a command that is stopped and one that the next message ends (three turns). `terminal-tabs`, `ports-auto`, `ports-private` and `ssh-endpoint` check the ways to the machine (one turn to begin with); the last one needs port 2222 to be open. `risk` starts a session of its own that lives for a quarter of an hour (one turn), and looks for `agy` when the profile lists Antigravity. `sign-in` opens Google's address for Antigravity and cancels. `theme` and `programs` look at the terminal, and `lights` at the words of a status (one turn). `plugin` (five turns, the same for every harness) adds two public plugin repositories on the page and uploads a small plugin, uses the start hook, a command, a skill and an MCP server in one session, and switches them off. `plugin-remote` (two turns) has a plugin that names the server at `HOSTED_CONNECTOR_URL`, adds a connector for it from the page, calls it, and switches the plugin off. The plugins belong to the person who runs it, and are removed at the end. `previews-view` (one turn), alone, has the agent write a page with a style and a script, a film, a table and a tree, opens each among the files and the outputs, and again after the end, and deletes them. `claude-tools` (one turn), alone, writes down which tools Claude Code offers in a session. With `antigravity` as the harness, `antigravity-models` is about its models (three turns, and one that is refused), `antigravity-images`, `antigravity-approval`, `antigravity-limits`, `antigravity-subagent` and `antigravity-stop` about what their names say (one to three turns each), and `antigravity-connector` lets a call of the connector at `HOSTED_CONNECTOR_URL` wait for more than three minutes. `desktop-open` opens the desktop of a new session, has the agent start a browser there, types, shares the clipboard and sends a picture (three turns); it records how long the installation took. `desktop-cutoff`, after it, takes the access away. `desktop-browser` (one turn) has the agent open a page and ask for you, takes the browser and hands it back, opens links from a terminal tab, and writes down what Firefox costs. After it, in the same session, `desktop-compact` (two turns) sends `/compact`, `desktop-memory` (one turn, or two alone) measures a harness at work beside Firefox, and `desktop-wake` pauses the machine and wakes it with **Terminal** and **Desktop**. The clipboard has to be allowed, and the machine must reach the packages of its system. With a git account of the person, `repo-picker` finds a repository in the dialog, `repo-cwd` starts a session in it (two turns), and `sweep` after it looks once at most of the page of that session, for any harness (one turn). `gh-read` has two sessions of its own and asks what `gh` says to somebody who may only read (three turns). `profile-make` makes `HOSTED_PROFILE` at Daytona on the settings pages, and `profile-drop` deletes it: use them for a profile of your own when several runs go on at the same time. `profile-latest` (one turn) has a profile with **Always latest** and says which release the machine got; `profile-delete`, after it, tries to delete that profile while its session has a machine, and deletes another one. These four take `DAYTONA_API_KEY` and `DAYTONA_REGION` from the environment file and run without other steps. These set no budget. The report has what the page showed at each change, because models differ in what they start: a command with `&` is not seen by any harness.

## Check it without a cloud

```sh
e2e/hosted.sh [directory for pictures]
```

It builds the production images and runs the stack in a project of its own, without host ports and with certificates of Caddy's own authority. A real browser signs in with a generated password, tries the development passwords, and comes back after a restart. Then an override for tests only (`deploy/compose/hosted-fake.yaml`) turns on the fake harness and the local provider, for a streamed answer and a terminal through the proxy. At the end the logs are searched for the secrets.
