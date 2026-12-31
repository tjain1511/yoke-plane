# Sign-in with Google on the hosted stack

**Size:** a small change. Configuration of the hosted identity provider, three settings, documents. No change to the api, the web app or the database.

## Why

An administrator can invite people under **Settings → Members**, but on the hosted stack nobody except the administrator can sign in: its identity provider (Dex) has a fixed list of people. The owner's teammates have Google Workspace accounts. They should sign in with those, and the product should never hold a password for them.

## Goals

- A teammate who was invited signs in with their Google account and lands in the organization with the invited role, with no file edited and no restart per person.
- Only accounts of the allowed Workspace domains can sign in with Google.
- The administrator's password keeps working, as a way in when the Google setup is wrong.
- Off by default. An installation without the settings behaves exactly as today.

## Not goals

- Invitation emails. The administrator tells the person.
- Joining without an invitation. Somebody of the domain who was not invited can sign in and belongs to no organization.
- Other identity providers, groups from Google, or removing people when they leave the Workspace.
- Moving the administrator to a Google identity.

## Must not happen

- A Google account outside the allowed domains gets in.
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
  - `YOKE_GOOGLE_DOMAINS`: one or more Workspace domains, separated by commas. Required with the client ID: `configure.sh` refuses a client ID without it, so "everybody with a Google account" cannot happen by omission.
- **`deploy/hosted/dex.yaml`** gets a `connectors` entry of type `google`, written only when the client ID is set: `redirectURI` is `https://<host>/dex/callback`, `hostedDomains` from the setting, the secret through Dex's own environment substitution.
- **`deploy/compose/hosted.yaml`** passes the three values to the `idp` service with empty defaults. No nested defaults.
- **Sign-in page:** with the connector on, Dex first shows a choice between Google and email, in the product's theme. With it off, the password form as today.
- **Invitations** work unchanged: the api accepts one when the address of the sign-in is verified, which Google states. An address is matched without regard to case.
- **`YOKE_MEMBER_EMAILS`** (people with the shared password) stays, for trials without Google.
- **Documents:** `docs/development/hosted.md` gets the steps in Google Cloud (consent screen "Internal", a web client, the redirect address) and the three settings.

## Checks

- `configure.sh`: stores the three; refuses a client ID without domains or without a secret; leaves a file without them untouched.
- The real Dex image starts and answers its discovery address in three cases: nothing set, members only, Google set. With Google set, its sign-in page offers both ways. This runs in CI, so that a setting that stops Dex is caught before an upgrade.
- On the hosted installation, after the owner created the client: an invited teammate signs in with Google and is a member; an account of another domain is refused; the administrator still signs in with the password. The owner or a teammate has to do the Google part by hand.

## Left to the builder

The exact wording of the page and the documents, and where the CI check lives.

## What the owner does

Creates an OAuth client in Google Cloud for the Workspace and puts its ID, secret and the domain into `.env.live`. The exact steps are in `docs/development/hosted.md`.
