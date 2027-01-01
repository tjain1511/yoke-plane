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

Then invite people, see [People who sign in](#people-who-sign-in), and add a [provider profile](#provider-profiles-for-real-harnesses).

## Settings of the installation

They are in `/var/lib/yoke/hosted.env` (mode 600), beside the generated secrets, and every later run of `install.sh` keeps them.

**With `install.sh`**, in front of the command as above, the first time or at any upgrade:

| Variable | Default | |
| --- | --- | --- |
| `YOKE_PUBLIC_HOST` | required the first time | Must lead to the machine before you start |
| `YOKE_PORTS_HOST` | `ports-<YOKE_PUBLIC_HOST>` | Pages of ports and previews get names below it, see [below](#what-to-be-aware-of) |
| `YOKE_ADMIN_EMAIL` | `admin@example.test` | Signs in, owns the organization, and may change platform settings |
| `YOKE_ORGANIZATION` | `main` | Short name of the first organization. Has no effect later |
| `YOKE_ENABLED_HARNESSES` | `claude-code,codex,antigravity` | An installation keeps the list it has: name all three once if one is missing |
| `YOKE_ALLOW_STORED_SUBSCRIPTIONS` | `false` | `true` lets people store the login of a subscription as a personal account. Read [decision 0008](../architecture/decisions/0008-harness-auth-modes.md) first: vendors restrict this |
| `YOKE_TLS` | `acme` | `internal` for tests without the internet |
| `YOKE_ACME_CA` | Let's Encrypt | `https://acme-staging-v02.api.letsencrypt.org/directory` for rehearsals. Nobody trusts its certificates, so the wait at the end fails and session machines do not connect |

**Set in the file.** Of these, `install.sh` passes on only `YOKE_MEMBER_EMAILS`, `YOKE_GOOGLE_CLIENT_ID` and `YOKE_GOOGLE_DOMAINS` when they are given on its command line; a secret is never given there. Add lines to `/var/lib/yoke/hosted.env`, then start the named services again, as in `sudo yoke-hosted up -d idp`:

| Variable | Default | Services | |
| --- | --- | --- | --- |
| `YOKE_GOOGLE_CLIENT_ID`, `YOKE_GOOGLE_CLIENT_SECRET` | none | `idp` | [Sign-in with Google](#sign-in-with-google). An ID without a secret stops the identity provider, and with it every sign-in |
| `YOKE_GOOGLE_DOMAINS` | none: every Google account | `idp` | Workspace domains, separated by commas |
| `YOKE_MEMBER_EMAILS` | none | `idp` | More people with a password, separated by commas |
| `YOKE_MEMBER_PASSWORD_HASH` | the administrator's | `idp` | Their shared password: a bcrypt hash, in base64 on one line |
| `YOKE_GITHUB_APP_SLUG`, `YOKE_GITHUB_APP_CLIENT_ID`, `YOKE_GITHUB_APP_CLIENT_SECRET` | none | `api` | The GitHub App of the installation: all three or none. Its callback URL is `https://<host>/oauth/git/callback`; [the guide](../product/git.md) has the other values. Administrators can also enter an App for their organization in the web app |
| `YOKE_GITHUB_URL`, `YOKE_GITHUB_API_URL`, `YOKE_GITLAB_URL`, `YOKE_GITLAB_API_URL` | github.com, gitlab.com | `api` | Another host of the same kind |
| `YOKE_BOOT_TIMEOUT_SECONDS` | `300` | `worker` | How long the runtime of a machine may take to connect |
| `YOKE_LOG_LEVEL` | `info` | all | |
| `YOKE_SECRETS_KEKS` | none | `api`, `worker`, `gateway` | Further encryption keys, only while [the key changes](setup.md#secrets) |

**Generated on the machine** and not meant to be changed: the passwords of the database, `YOKE_SECRETS_KEK`, `YOKE_SESSION_SECRET`, `YOKE_OIDC_CLIENT_SECRET`, `YOKE_METRICS_TOKEN`, `YOKE_SIGN_IN_TOKEN`, `YOKE_PLATFORM_ID` and the hash of the administrator's password.

**For one run of `install.sh`** and not kept: `YOKE_WAIT_SECONDS` (300), how long it waits at the end, and `YOKE_MACHINE_WAIT_SECONDS` (90), how long an upgrade waits at most for machines that are starting; `0` does not wait.

Every public address comes from `YOKE_PUBLIC_HOST`: the web app and the allowed `Origin`, Dex's issuer and redirect, the address that runtimes dial (`YOKE_CONTROL_PLANE_URL`), and the gateway (`https://<host>/gateway`).

## Operate

`yoke-hosted` is Compose for this stack:

```sh
sudo yoke-hosted ps
sudo yoke-hosted logs -f api worker
sudo yoke-hosted exec api node -e 'fetch("http://127.0.0.1:8080/metrics", { headers: { authorization: `Bearer ${process.env.YOKE_METRICS_TOKEN}` } }).then((r) => r.text()).then(console.log)'
```

- **Logs** go to the journal of the machine. `yoke-hosted logs` shows those of the containers that exist now; an upgrade replaces them. For everything since the installation: `sudo journalctl -o cat CONTAINER_NAME=yoke-hosted_api_1`.
- **Callers' addresses** are not in the logs. Rootless Podman forwards the ports, so every request seems to come from its own network (`10.89.0.x`).
- **Upgrade:** make a new bundle and run `install.sh` with it; see [Upgrade](#upgrade).
- **Change a setting or the host name:** run `install.sh` again with that variable, or edit the file, as the tables above say. After a new host name, machines that are running cannot find the control plane any more: end the sessions first.
- **New password:** `sudo sh install.sh --rotate-admin-password yoke-hosted.tar.gz`. Browsers that are signed in stay so for up to 12 hours.
- **Back up:** the database and the settings belong together. Without `YOKE_SECRETS_KEK` the stored credentials cannot be read.

  ```sh
  sudo yoke-hosted exec -T postgres pg_dump -U yoke -Fc yoke > yoke.dump
  sudo cp /var/lib/yoke/hosted.env hosted.env.backup    # secret
  ```

  A snapshot of the disk has both.

  An upgrade makes such a dump by itself. It does not copy the settings file.
- **Tear down:** end all sessions in the web app and wait until their machines are gone, because nothing else removes them at the provider. Then terminate the instance, and release its address and its security group.

## Upgrade

Make a new bundle and run `sudo sh install.sh yoke-hosted.tar.gz`. No variables are needed. Data, secrets, settings and certificates stay. In this order it

1. unpacks the bundle and checks the settings,
2. builds the images, while the old stack runs on,
3. waits up to 90 seconds for session machines that are starting (`deploy/hosted/wait-for-machines.sh`), then says how many are left and goes on,
4. writes a dump of the database to `/var/backups/yoke/before-upgrade-<time>.dump` and keeps the five newest. If that fails it stops, and the old stack goes on,
5. stops the worker first, which hands back what it had not finished, then the rest,
6. starts the new stack, which migrates the database, and waits until it answers.

It took under three minutes on an `m7i-flex.large`; the stack is away only while its containers are replaced, 16 seconds in one measurement with an idle session, which went on by itself (2026-12-29).

- **Running turns:** runtimes reconnect by themselves, but one that is silent for longer than `YOKE_RUNTIME_SILENCE_SECONDS` (60) while the worker runs is given up. Upgrade when no turn is running.
- **Machines that are still starting:** the new worker continues on the same machine, so the person waits longer but gets no error. Only an upgrade that takes longer than `YOKE_BOOT_TIMEOUT_SECONDS` from the start of the machine ends it; the message then gets a new machine by itself. This was tested with the local provider and has not been watched with a real one.
- **There is no way back** after a migration, except the dump.

## People who sign in

The product keeps no passwords. People sign in at the identity provider of the stack, and an invitation under **Settings → Members** decides who belongs to an organization. Somebody who signs in without one sees "No organization" and nothing else. An invitation is accepted at the first sign-in with its address; no email is sent, so tell the person.

There are three ways to sign in:

- **The administrator's password**, always. It is also the way in when one of the others is set up wrongly.
- **More people with a password**, for a trial: `YOKE_MEMBER_EMAILS`. They share the administrator's password, or another one whose hash is in `YOKE_MEMBER_PASSWORD_HASH`.
- **Google**, for a team. Nobody has signed in with a real Google account yet; it was checked up to Google's own page.

### Sign-in with Google

1. In the Google Cloud console, create a project and set up the consent screen. For a Workspace choose **Internal**. For personal accounts choose **External** and add every person as a test user; that list holds 100 people and ends when you publish the app.
2. Create an OAuth client of type **Web application** with the redirect address `https://<host>/dex/callback`.
3. Add its values to `/var/lib/yoke/hosted.env`, and start the identity provider again with `sudo yoke-hosted up -d idp`:

   ```sh
   YOKE_GOOGLE_CLIENT_ID=<client id>
   YOKE_GOOGLE_CLIENT_SECRET=<client secret>
   ```

4. Invite each person with the address of their Google account. Upper and lower case do not matter.

The sign-in page then offers Google and the password. `YOKE_GOOGLE_DOMAINS` limits Google to accounts of those Workspace domains. **Without it every Google account can sign in**, and only the invitation decides what they reach; personal accounts have no domain, so it has to stay empty for them.

Google is a connector of the identity provider of the stack (Dex), so the product still talks to one provider only ([decision 0020](../architecture/decisions/0020-single-instance-hosted-control-plane.md)). Two scripts check the settings, and `e2e/hosted.sh` runs both: `deploy/hosted/configure.test.sh` tries what is accepted, and `deploy/hosted/dex.test.sh` starts the identity provider with every combination, because a wrong one would stop every sign-in.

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
| AWS EC2 | `region`, best the one of this installation. The default type is `t3.small` | `accessKeyId`, `secretAccessKey` | Canonical's newest Ubuntu 26.04 server image, found by name. Your own `imageId` must run cloud-init and systemd and have the user `ubuntu` with `sudo` |
| Railway | `projectId`; `environment` if it is not `production` | `token` | Railway's default. Your own needs bash, `useradd`, `gzip` and what Daytona's needs |

### Which region

Every key, click and picture of a terminal or a desktop goes from the person to this installation, from there to the machine, and back. The two distances add up, and nothing makes them shorter but a nearer place.

- **Put the installation near the people**, and **machines near the installation**.
- A new profile starts with the nearest region. The installation measures the way to each region when somebody opens the form (a few connections to public addresses of Amazon, kept for ten minutes; for Daytona and Railway it is an estimate, because they have no address for each region). The form and the page of a profile warn about a region that is 100 ms away or more, and about a profile without one.
- Existing profiles keep their region. To change it, add a version, check it and enable it; it applies to new machines.
- At Daytona `earth`, `us` and no region at all mean that Daytona chooses, each time anew. Not every region that it lists can start a Linux machine: the first machine fails then, and says so.
- The number in the bar of a terminal or desktop opens the parts: you and the server, server and machine, and what the machine itself takes.

Measured on 2027-01-02, from an installation in Asia to its machines, medians: 1 ms in the same region of EC2; 66 to 81 ms to Singapore (Railway); 124 to 133 ms to Europe; 209 to 266 ms to the United States. The way of the person, about 40 ms there, comes on top.

To measure it yourself, with machines of your own account that are destroyed after it: `HOSTED_CHECK=latency HOSTED_REGIONS=<region>,<region> e2e/hosted-live.sh <provider>`.

**Always latest**, a switch for each CLI and off by default, stores `latest` instead of a version: every new machine then installs the newest release at that time. New releases are not tested with the platform, so one that breaks an adapter breaks new sessions. To go back to the tested version, switch it off in a new version of the profile, then check and enable that. It applies to new machines only: a session whose machine already has a release keeps it. Two machines of one profile can have different versions. The worker's log line `runtime started` names what was installed. A CLI whose field is empty is not installed, and saved profiles stay as they are.

With an image of your own nobody checks whether the CLI is in it. Installing took 3 to 19 seconds for each CLI in the runs of 2026-12-29.

From the first message to the first words of the answer, with a new machine, Claude Code took 20 to 25 seconds on Daytona, 29 to 45 on Railway and 50 to 54 on EC2, where a third to a half is waiting for SSH.

**EC2 and port 22.** For the time of a bootstrap the worker opens port 22 of the machine for its own address, which it asks `checkip.amazonaws.com` for each time (`egressAddress` in `ec2/adapter.ts`). On an instance with an Elastic IP that is this address, also for session machines in the same VPC, because the worker connects to their public address. That worked with both in one default VPC. There is nothing to configure. It would be wrong behind several NAT addresses.

**What is missing or not known:**

- **Antigravity** has run on Daytona and EC2, with a real Google account that was signed in through the product; not on Railway. Only the versions in `ANTIGRAVITY_RELEASES` (`packages/compute-adapters/src/machine-settings.ts`) and the newest one of Google can be installed. It is 123 MB to download and 355 MB on disk, and needs an image with glibc, `sha512sum` and `tar`; the default images have that. Whether Google keeps old versions is not known.
- There is no prepared image, so every start depends on `nodejs.org` and `registry.npmjs.org`.
- Codex has run on Daytona and Railway, not on EC2. Claude Code has run on all three. The default images have `script` and `stty` for the terminal, and a first process that collects the helper Codex leaves behind. An image of your own needs both.
- A connector was called from machines on Daytona and EC2, with Claude Code and a public server without sign-in only. Ports work on all three providers, through the API.
- After a pause on Daytona the first words took 6.5 and 7.0 seconds: about 2.5 until the runtime is connected again, the rest is the CLI.

## Antigravity with your own subscription

Check Google's terms for stored subscription logins first; storing them is off by default. See [decision 0032](../architecture/decisions/0032-harness-sign-in.md).

1. Turn it on, with the bundle that is installed or a new one. Both variables are kept for later runs:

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
- **The administrator's password** has no second factor and no lock after failed attempts. It has 128 random bits. Do not replace it with a chosen one.
- **`sslip.io`** answers for the name. If it fails or lies, people and machines go elsewhere; the certificate stops them only as long as nobody else gets one for that name. Use a name of your own for anything that lasts.
- **Let's Encrypt** limits certificates per name and per domain, and `sslip.io` is shared with strangers. The certificate is in the volume `proxy-data`; do not delete it without need. Names with certificates are public, so expect scanners at once.
- **Pages of ports** get names below `ports-<your host>` (`YOKE_PORTS_HOST`). With `sslip.io` these lead to the machine by themselves. With a name of your own, add one DNS record: `*.ports-<your host>` to the same address, or choose another name with `YOKE_PORTS_HOST=<name>` when you run `install.sh`, best below a domain that has nothing else. Each page gets its certificate at the first visit, which takes some seconds. Let's Encrypt gives 50 new ones a week for a registered domain. `sslip.io` is not on the public suffix list, so it counts as one domain with everybody who uses it: a new page can fail to get a certificate through no fault of yours.
- **`/metrics`** is refused by the proxy, and the services want `YOKE_METRICS_TOKEN` besides.
- The scripted harness ("Scripted (development)") does not exist here: it is in no list, form or setting, and no session, account or webhook can be made for it, unless `YOKE_ENABLED_HARNESSES` names `fake`.
- Commands as connectors, private addresses for connectors and secret sources, and the local provider are off.

## Check it with a real provider

```sh
YOKE_HOSTED_URL=https://<host> YOKE_HOSTED_PASSWORD_FILE=<file> e2e/hosted-live.sh daytona
```

Billable, a few cents at most and some turns of your plan. It needs the development image, `.env.live` ([testing.md](testing.md#live-tests)) and an installation that allows stored subscriptions. The provider can also be `aws-ec2` or `railway`, and a second word names the harness: `claude-code`, `codex` or `antigravity`. It signs in as the owner, stores the credentials there as the settings pages do, runs one session with a terminal, ends it and waits until its machine is gone. Look at the provider's own list afterwards. The harness account is removed at the end; the provider profile stays, with its credentials: disable it, and rotate the key if the installation should not keep it. `HOSTED_IDLE=0` waits for the pause as well.

`HOSTED_CHECK` runs something else instead:

| `HOSTED_CHECK` | What it does | Before you run it |
| --- | --- | --- |
| `features` | Permission modes, another model, tokens and limits, and a public repository, in about seven short turns. `HOSTED_MOVE_TO=aws-ec2` also moves the session there and back | Its profiles are called `features …` and are disabled at the end |
| `private-repository` | Clones `HOSTED_REPOSITORY` at `HOSTED_REPOSITORY_REF` with the fine-grained token `GITHUB_ACCESS_TOKEN` of the environment file, searches the machine for a token, and disconnects the account while the session is open. It only reads at GitHub | For about a second it sets **Owners of repositories** of the organization to a name that does not match, so sessions with other repositories are refused then. It stops when the person already has a git account there |
| `latency` | How far away machines are: each part of the way, the echo of a key, the pointer and the picture of a desktop. No turn | One profile and one session for each of `HOSTED_REGIONS`, removed after it. `HOSTED_ACCOUNT` names a harness account that is there |
| `own-profile` | Makes a provider profile and a harness account, both called `HOSTED_PROFILE`, for `experience`. With `HOSTED_DROP=1` it ends the sessions of that account, waits until their machines are destroyed, and deletes both | Use a name that nobody else uses. Give the same one as `HOSTED_ACCOUNT` to `experience` |
| `experience` | What a person sees of one session in Chromium: pictures, effort, details, changes, sidebar, a phone's width and a budget | For a few minutes the project has a budget of $0.01 for turns with API keys: **do not run it where such turns matter**. Needs the image of `e2e/gallery`, and a profile (`HOSTED_PROFILE`) and an account (`HOSTED_ACCOUNT`, its label) that are there. It never pushes |

`HOSTED_STEPS=<step>,<step>` with `experience` takes single steps instead: terminals, ports, SSH, the desktop and its browser, files and outputs, repositories, skills, plugins, connections, background work, clearing a conversation, rules of connectors, connections that fail, settings of a repository, the list of sessions, provider profiles, and what is special about Antigravity. These set no budget. **The comment at the top of `e2e/hosted-live.sh` lists every step** with its turns and what it needs. Remove what a run stored when it was interrupted.

## Check it without a cloud

```sh
e2e/hosted.sh [directory for pictures]
```

It builds the production images and runs the stack in a project of its own, without host ports and with certificates of Caddy's own authority. A real browser signs in with a generated password, tries the development passwords, and comes back after a restart. Then an override for tests only (`deploy/compose/hosted-fake.yaml`) turns on the fake harness and the local provider, for a streamed answer and a terminal through the proxy. At the end the logs are searched for the secrets.
