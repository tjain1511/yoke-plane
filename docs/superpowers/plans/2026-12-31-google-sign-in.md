# Sign-in with Google on the hosted stack: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An invited person signs in to the hosted stack with a Google account, switched on by settings and off by default.

**Architecture:** The hosted identity provider (Dex) gets a Google connector that its configuration writes only when a client ID is set. The api, the web app and the database do not change: the api already accepts an invitation at the first sign-in with a verified address. A check starts the real Dex image in every combination of settings, in the CI job of the hosted stack.

**Tech stack:** Dex v2.46.1 (its configuration template with `getenv`), POSIX sh, Podman Compose.

**Spec:** `docs/superpowers/specs/2026-12-31-google-sign-in-design.md`

## Global constraints

- Off by default: with none of the three settings, the stack behaves exactly as before.
- Settings: `YOKE_GOOGLE_CLIENT_ID`, `YOKE_GOOGLE_CLIENT_SECRET`, `YOKE_GOOGLE_DOMAINS` (optional, commas between domains).
- The client secret is never printed, never an argument of a program, never in the repository or an image.
- No nested defaults in Compose (`${A:-${B}}` is not expanded by every Compose provider; it stopped Dex once).
- The administrator's password and `YOKE_MEMBER_EMAILS` keep working.
- Nothing private in the repository: placeholders such as `example.test` and `<client id>` only.
- Commits as `Claude <noreply@anthropic.com>`, Conventional Commits, one logical change each.

## Review focus

1. A client ID without a secret: `configure.sh` must refuse, not write a file that stops Dex.
2. A secret or a domain with characters that mean something to YAML or Compose (quote, `$`, `#`, space): refused by a pattern, as the other settings are.
3. `YOKE_GOOGLE_DOMAINS` with a trailing comma or an empty entry: no empty domain in the configuration.
4. An address invited as `Name@Example.test` and Google answering `name@example.test`: the invitation is still accepted (check how the api compares; add a test if it is not covered).
5. An upgrade of an installation that has none of the settings: Dex starts and its page is the password form, with no choice of connector first.

---

### Task 1: Settings in `configure.sh` and Compose

**Files:**
- Modify: `deploy/hosted/configure.sh` (the header list of settings, and after the `YOKE_MEMBER_EMAILS` block)
- Modify: `deploy/compose/hosted.yaml` (service `idp`, `environment`)
- Create: `deploy/hosted/configure.test.sh`

**Interfaces:**
- Produces: three lines in the env file, present only when a client ID was given: `YOKE_GOOGLE_CLIENT_ID`, `YOKE_GOOGLE_CLIENT_SECRET`, `YOKE_GOOGLE_DOMAINS` (the last only when given). The `idp` container gets all three, empty when unset.

- [ ] **Step 1: Write `deploy/hosted/configure.test.sh`**, a POSIX sh script that runs `configure.sh` against files in a `mktemp -d` directory and exits non-zero at the first failed expectation. Cases:
  - nothing given → the file has no line starting with `YOKE_GOOGLE_`
  - ID `1234-abc.apps.googleusercontent.com` + secret `GOCSPX-abc_DEF-123` → both stored; no `YOKE_GOOGLE_DOMAINS` line
  - the same + `YOKE_GOOGLE_DOMAINS=example.test,team.example.test` → stored as given
  - ID without secret → exit code not 0, message contains `YOKE_GOOGLE_CLIENT_SECRET`, the file is unchanged
  - secret `a"b`, secret `a b`, domains `example.test,`, domains `bad domain` → each refused
  - a second run with nothing in the environment keeps the stored three (as the other settings do)
  - the output of every run does not contain the secret
- [ ] **Step 2: Run it** — `sh deploy/hosted/configure.test.sh` — expected: fails at the second case.
- [ ] **Step 3: Implement in `configure.sh`.** Read each value from the environment or the stored one, as `members` does. Patterns: ID `[A-Za-z0-9._-]+`; secret `[A-Za-z0-9._~-]+`; domains `$label(\.$label)+(,$label(\.$label)+)*`. Only when an ID is present: require the secret (`fail 'YOKE_GOOGLE_CLIENT_SECRET is required with YOKE_GOOGLE_CLIENT_ID'`), then `setting` the ID and the secret, and the domains when present. Add the three to the header list.
- [ ] **Step 4: Add to `idp.environment` in `hosted.yaml`:** `YOKE_GOOGLE_CLIENT_ID: ${YOKE_GOOGLE_CLIENT_ID:-}`, `YOKE_GOOGLE_CLIENT_SECRET: ${YOKE_GOOGLE_CLIENT_SECRET:-}`, `YOKE_GOOGLE_DOMAINS: ${YOKE_GOOGLE_DOMAINS:-}`, with a one-line comment.
- [ ] **Step 5: Run** `sh deploy/hosted/configure.test.sh` — expected: `configure.sh: all cases passed`.
- [ ] **Step 6: Commit** — `feat(hosted): settings for sign-in with Google`.

### Task 2: The connector in Dex, and a check that Dex starts

**Files:**
- Modify: `deploy/hosted/dex.yaml`
- Create: `deploy/hosted/dex.test.sh`
- Modify: `e2e/hosted.sh` (run both test scripts before the stack starts)

**Interfaces:**
- Consumes: the three variables of Task 1 in the container's environment.
- Produces: with an ID set, Dex offers a connector with id `google` and name `Google`; its redirect address is `https://<YOKE_PUBLIC_HOST>/dex/callback`.

- [ ] **Step 1: Write `deploy/hosted/dex.test.sh`.** For each case it starts `ghcr.io/dexidp/dex:v2.46.1-alpine` (the tag read from `deploy/containers/Containerfile.prod`, not repeated) with `deploy/hosted/dex.yaml` mounted, a throwaway bcrypt hash, no published port, and asks inside the container (`podman exec … wget -qO-`) for `http://127.0.0.1:5556/dex/.well-known/openid-configuration` (must answer) and for the page of `http://127.0.0.1:5556/dex/auth?client_id=yoke-plane&redirect_uri=https://h.example.test/auth/callback&response_type=code&scope=openid+email` (following redirects). Unique container name with `$$`; removed in a `trap`. Cases and what the page must contain:
  - nothing set → the password form (`name="password"`), and not `Google`
  - `YOKE_MEMBER_EMAILS=user@example.test` → the same
  - Google ID + secret → `Google` and the link to the email form
  - Google ID + secret + domains `example.test,team.example.test` → the same, and Dex's log has no line with `error`
  - Google ID + secret + member emails → the same
- [ ] **Step 2: Run it** — `sh deploy/hosted/dex.test.sh` — expected: the first two cases pass, the third fails (no `Google`).
- [ ] **Step 3: Add to `dex.yaml`,** before `enablePasswordDB`, written only when `getenv "YOKE_GOOGLE_CLIENT_ID"` is not empty: a `connectors` list with one entry, `type: google`, `id: google`, `name: Google`, and `config` with `clientID` from the variable, `clientSecret: $YOKE_GOOGLE_CLIENT_SECRET` (Dex's own substitution, so the template never holds the value), `redirectURI`, and `hostedDomains` as a list only when `YOKE_GOOGLE_DOMAINS` is not empty, skipping empty entries. Update the comment at the top of the file.
- [ ] **Step 4: Run** `sh deploy/hosted/dex.test.sh` — expected: `dex: 5 cases passed`.
- [ ] **Step 5: Call both test scripts from `e2e/hosted.sh`,** first thing after its own checks of tools, so the CI job "Hosted stack" runs them.
- [ ] **Step 6: Review focus 4.** Find where the api matches an invitation to the address of a sign-in (`apps/api/src/auth/routes.ts`, `createInvitation`/acceptance in `packages/db` or `packages/domain`). If an integration test already shows that case does not matter, name it in the commit message; if not, add one beside the existing invitation tests, and fix the comparison if it fails.
- [ ] **Step 7: Commit** — `feat(hosted): sign-in with Google through the identity provider`.

### Task 3: Documents

**Files:**
- Modify: `docs/development/hosted.md` (the "More people" item becomes a short section)
- Modify: `docs/progress/current-state.md`, `docs/progress/tasks.md` (one task, `review` until a real Google sign-in was seen)

- [ ] **Step 1: Write the section "People who sign in"** in `hosted.md`: the three ways (the administrator's password; `YOKE_MEMBER_EMAILS` for a trial; Google), that an invitation is always needed, and for Google the steps: create a project, the consent screen ("Internal" for a Workspace; "External" with the people as test users for personal accounts, at most 100 until it is published), a client of type "Web application" with the redirect address `https://<host>/dex/callback`, then the three settings at an upgrade. State plainly that without `YOKE_GOOGLE_DOMAINS` every Google account can sign in and sees "No organization" unless invited.
- [ ] **Step 2: Run** `pnpm -s exec prettier --check docs` — expected: all files pass.
- [ ] **Step 3: Commit** — `docs: people who sign in to the hosted stack`.

### Task 4: The hosted installation (needs the owner's client)

- [ ] **Step 1:** Push; the CI run of `develop` must be green in "Hosted stack".
- [ ] **Step 2:** Give the owner the redirect address and the steps of Task 3. Wait for the client ID and secret in `.env.live`.
- [ ] **Step 3:** Put the two values into `/var/lib/yoke/hosted.env` on the installation without printing them, upgrade, and check: `readyz` 200, the discovery address 200, the sign-in page offers Google, the administrator still signs in with the password.
- [ ] **Step 4:** The owner invites their Google address under Settings → Members and signs in with Google. Record the result in `current-state.md`; set the task to `done` only then.
