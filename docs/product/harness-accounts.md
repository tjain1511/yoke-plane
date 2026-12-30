# Harness accounts

A harness account is the login with which Claude Code, Codex or Antigravity runs in your sessions. **Settings → Harness accounts → Add account**.

## An API key

Works for every harness and can be shared with a project, if you may do that. The usage is billed by the vendor for each token.

## Your own subscription

Only where the operator allows it ([decision 0008](../architecture/decisions/0008-harness-auth-modes.md)), and only for yourself: it is always a personal account, and never part of a pool.

**Antigravity:**

1. Choose Antigravity, a label, and **Sign in with Antigravity**.
2. Open Google's page from the dialog and sign in there, in your own browser. The product never sees your password.
3. Google's page then shows a code. Paste it into the dialog within five minutes. The whole address of that page works too.
4. With several plans, choose the one to use.

Where the operator has not set up signing in, or if you prefer it, paste the token file that `agy login` made on a machine of yours.

**Claude Code and Codex:** paste the login of their own programs. The dialog says how to get it.

## Signing in again

Google ends a login that was not used for six months, and one that you took back. A turn then fails with "Sign in again". **Rotate** on the account does that; it accepts only the same Google account. For another one, add another account.

## Taking the access back

**Remove** deletes the login here, and sessions can no longer use it. Google does not hear of that: end the access of Antigravity at [myaccount.google.com/connections](https://myaccount.google.com/connections) as well, above all if you think that somebody has a copy.

## What to know first

- The login is stored encrypted and given to a session's machine for each turn. The agent runs there with your login, so whatever can take over the agent can read it, as on your own computer.
- Check the vendor's terms before you store a subscription login here: they may restrict it, and the vendor could block the account. Storing them is off unless the operator turned it on. See [decision 0032](../architecture/decisions/0032-harness-sign-in.md).
