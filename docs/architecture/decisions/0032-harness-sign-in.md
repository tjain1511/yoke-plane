# 0032 · Subscriptions are connected by running the vendor's own sign-in in a service of its own

**Status:** accepted · 2026-12-30 · the service also reads the limits of a plan ([0029](0029-live-limits.md))

**Context.** Connecting a subscription meant signing in on one's own computer and pasting a login file. For Antigravity that file is hidden, and hosted machines could not have the CLI at all. People want to click and sign in at Google.

What was found out, with the unmodified CLI 1.6.6 against a stand-in for Google, without an account:

- `agy login --no-browser` works without a terminal. It prints an address at `accounts.google.com`, waits for the code (or the whole address) that Google's page for Antigravity then shows, asks for the plan, also when there is only one, and writes one file with an access token for an hour and a refresh token.
- **Renewal.** The CLI renews an access token by itself and with the same refresh token several times, also while it signs in, although the stand-in returned a new one each time. It stores a new one when it renews an expired login and gets one. If Google ended the old token then, the vendor's own sign-in would break. So copies of one login on several machines can be used and renewed independently; that was done with a real login. Google ends a refresh token after six months without use, when the person takes the access back, and when one Google account has more than 100 for one client.
- `agy logout` deletes files only. Nothing is ended at Google.
- Google's installer always takes the newest version, but the manifest it reads names an address with the version and a build number, and a SHA-512.

**Decision.**

1. **The vendor's program signs in**, unmodified. It has the client's credentials and the PKCE verifier. We hold no client secret of Google, ask for no password, and speak to no endpoint of Google ourselves.
2. **It runs in a service of its own, `apps/sign-in`**: its own container on Debian, because the CLI needs glibc and our other images have musl. Not root, read-only, no capabilities, no key of the secret store, no database, no socket of the container engine, and a network with the api only. It has no route from outside, and wants a shared token from the api. The program would otherwise run beside the key that opens every stored secret. No session machine is needed for a sign-in.
3. **Each sign-in is one process** with a HOME of its own in memory. It is killed and its files are deleted after the last step, a failure, a cancellation, or when the person takes longer than the program waits: `agy` gives up after five minutes, and no flag changes that. At most 20 wait at once, one for each person and harness. A restart of the service ends them; the person starts again.
4. **The api keeps the state**: a row in `harness_sign_ins` before the service is asked, tied to the person and the organization. It is deleted in the transaction that stores the login, so it is used once. The login goes from the service to the secret store in one answer, and never to a browser, a log or the audit log.
5. **Signing in again** replaces the login of an account, but only with one of the same person at the vendor, as far as the stored login says whose it is.
6. **The whole file goes to every turn**, as before (`YOKE_AGY_TOKEN`), and what a machine renews is thrown away. Nothing is taken back from a machine: the agent there could put another account in its place. When Google refuses the login, the turn fails and says to sign in again.
7. **Machines install a pinned version.** `packages/compute-adapters/src/machine-settings.ts` has the build and the checksums of the versions we tried. Another version is installed only while Google's own manifest names it, with the checksum there. The CLI's own updates are off.
8. The rest of what is specific to the CLI is in `packages/harness-adapters/src/antigravity`, behind `HarnessAdapter.startSignIn`. Another harness gets a sign-in by implementing it. Pasting the login file stays possible.

**Terms.** The login is handed back only to the same unmodified program, for the same person. Subscriptions are personal accounts only and are never in a pool. Storing them is off by default: whoever turns on `YOKE_ALLOW_STORED_SUBSCRIPTIONS` ([0008](0008-harness-auth-modes.md)) must check first what the vendor's terms say about a service that keeps a subscription login, and carries the risk, up to a blocked account.

**Alternatives.** Doing OAuth ourselves with the client ID and secret from the CLI: no program to run and central renewal, but it uses the vendor's client outside of the vendor's program, and it breaks when Google changes the client. Running the CLI in the api or the worker: no new service, but a third party's program beside the encryption key. A machine at a compute provider for each sign-in: the best isolation, but it needs a provider profile first, costs money and takes a minute. Receiving Google's redirect ourselves: not possible, because the client only allows Google's own page and addresses on the person's computer.

**Consequences.** The person carries a code from Google's page to ours. The words that the CLI prints are an interface now: a new version has to be tried before its number is changed (`fake-agy-login.mjs` says what is expected). `e2e/hosted.sh` starts the real CLI in the real image as far as the address. The image is 635 MB (arm64). If Google removes old builds, new machines cannot install them, and the image cannot be built, until the version is raised.
