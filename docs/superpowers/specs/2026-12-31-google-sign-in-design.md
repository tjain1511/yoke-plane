# Sign-in with Google on the hosted stack

**Size:** a small change. Configuration of the hosted identity provider, three settings, documents. No change to the api, the web app or the database.

## Why

An administrator can invite people under **Settings → Members**, but on the hosted stack nobody except the administrator can sign in: its identity provider (Dex) has a fixed list of people. The owner and their teammates have Google accounts, personal ones for now and a Workspace later. They should sign in with those, and the product should never hold a password for them.

## Goals

- A teammate who was invited signs in with their Google account and lands in the organization with the invited role, with no file edited and no restart per person.
- An invitation decides who gets in: a Google account that was not invited can sign in and sees only a page saying that it belongs to no organization. It cannot create one.
- An installation can limit Google sign-in to its Workspace domains. That is optional, because personal accounts have no domain.
- The administrator's password keeps working, as a way in when the Google setup is wrong.
- Off by default. An installation without the settings behaves exactly as today.

## Not goals

- Invitation emails. The administrator tells the person.
- Joining without an invitation.
- Other identity providers, groups from Google, or removing people when they leave the Workspace.
- Moving the administrator to a Google identity.

## Must not happen

- Somebody who was not invited reaches anything of an organization.
- Where domains are set, a Google account outside them gets in.
- The client secret appears in the repository, in a log or in an image.
- A wrong Google setting stops the identity provider from starting, and with it every sign-in. (A broken setting did exactly that once.)

## Approaches

1. **Google as a connector of the existing identity provider. Chosen.** Dex has a Google connector with a list of allowed domains. The api keeps talking to Dex only, so nothing else changes, and the password of the administrator stays.
2. **The api talks to Google directly, without Dex.** One part fewer, but the administrator's account is bound to Dex, so it would have to be moved, and there is no way in when Google is misconfigured.
3. **Accounts in the product, with invitation emails and passwords.** Works without Google, but needs email, stored passwords and resets, for people who already have accounts.

## Design

- **Settings** of the hosted stack, in `hosted.env` through `configure.sh`:
  - `YOKE_GOOGLE_CLIENT_ID`: turns the connector on when set.
  - `YOKE_GOOGLE_CLIENT_SECRET`: a secret; stored by `configure.sh`, never printed.
  - `YOKE_GOOGLE_DOMAINS`: optional; one or more Workspace domains, separated by commas. Without it every Google account can sign in, and the invitation alone decides. The documents say so plainly.
- **`deploy/hosted/dex.yaml`** gets a `connectors` entry of type `google`, written only when the client ID is set: `redirectURI` is `https://<host>/dex/callback`, `hostedDomains` only when domains are set, the secret through Dex's own environment substitution.
- **`deploy/compose/hosted.yaml`** passes the three values to the `idp` service with empty defaults. No nested defaults.
- **Sign-in page:** with the connector on, Dex first shows a choice between Google and email, in the product's theme. With it off, the password form as today.
- **Invitations** work unchanged: the api accepts one when the address of the sign-in is verified, which Google states. An address is matched without regard to case.
- **`YOKE_MEMBER_EMAILS`** (people with the shared password) stays, for trials without Google.
- **Documents:** `docs/development/hosted.md` gets the steps in Google Cloud (a web client and its redirect address; the consent screen "Internal" for a Workspace, or "External" with the people listed as test users for personal accounts) and the three settings.

## Checks

- `configure.sh`: stores the three; refuses a client ID without a secret; leaves a file without them untouched.
- The real Dex image starts and answers its discovery address in four cases: nothing set, members only, Google set, Google with domains. With Google set, its sign-in page offers both ways. This runs in CI, so that a setting that stops Dex is caught before an upgrade.
- On the hosted installation, after the owner created the client: somebody invited signs in with Google and is a member; a Google account that was not invited sees "No organization" and nothing else; the administrator still signs in with the password. The owner or a teammate has to do the Google part by hand.

## Left to the builder

The exact wording of the page and the documents, and where the CI check lives.

## What the owner does

Creates an OAuth client in Google Cloud and puts its ID and secret into `.env.live`. The exact steps are in `docs/development/hosted.md`.
