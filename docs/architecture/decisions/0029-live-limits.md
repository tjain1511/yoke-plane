# 0029 · The vendor is asked for the limits of a plan when somebody opens them

**Status:** accepted · 2026-12-30 · asked for by the owner · supersedes the part of [0023](0023-reported-cost-and-limits.md) about limits · builds on [0008](0008-harness-auth-modes.md)

**Context.** Limits came only from what a CLI says during a turn, so they were as old as the last turn and missed all use outside of Yoke Plane. The owner wants the numbers of now whenever somebody looks. The addresses that the vendors' own programs ask are not documented. What follows was read out of the CLIs and tried on 2026-12-30.

| | Address | What it takes | Live numbers |
| --- | --- | --- | --- |
| Codex 0.179.0 | `GET https://chatgpt.com/backend-api/wham/usage` | `Authorization: Bearer` with the access token of `auth.json`, and `ChatGPT-Account-Id` | yes |
| Claude Code 2.1.358 | `GET https://api.anthropic.com/api/oauth/usage`, header `anthropic-beta: oauth-2025-04-20` | a login with the scope `user:profile` | no: a token of `claude setup-token`, which is what we store, has only `user:inference` |
| Antigravity 1.6.6 | `agy usage --json`, the CLI itself | the login file, and Google | yes, in the sign-in service (added later, see below) |

With a real setup token, Anthropic answers 403 `permission_error`, "OAuth token does not meet scope requirement user:profile". Counting tokens with it works, and its answer has no header about limits.

**Decision.**

- **Only when somebody looks.** Opening the limits in the chat, on the page for a new session, in the details of a session, or a page with limits of plans, sends `POST …/harness-accounts/:id/limits/refresh`. Nothing asks in the background. The last known numbers are shown at once, and stay when there is no answer.
- **Only with one's own login.** Whoever may read everybody's usage still sees the last known numbers of others, and cannot have their logins used.
- **The adapter asks** (`readLimits` in `packages/harness-adapters`), from the control plane, without a CLI and without a turn. An adapter whose stored login cannot do it has no `readLimits`. It sends the access token to the vendor's own host and nowhere else: the address is fixed, redirects are not followed, private addresses are refused. It says `yoke-plane` as its user agent and does not pose as the CLI.
- **It never renews a login.** A new token would end the one that turns use. An access token that ran out is refused, and the page says so.
- **At most once a minute for an account,** also after a failure, across all replicas. The answer has five seconds.
- **One place for both.** An answer replaces the windows that turns reported, in the same row; `source` says which of the two came last. A later turn adds to it as before.
- **Off switch.** `usage.liveLimits` is on by default. An administrator can turn it off or lock it, and a person can turn it off for their own logins. Then everything is as it was before this decision.

**Added for Antigravity (M9-12, 2026-12-30).** The login is only used by Google's own program ([0032](0032-harness-sign-in.md)), so no address of Google is asked. The sign-in service has that program already. The api sends it the stored login (`POST /limits`), it runs `agy usage --json` with a HOME of its own in memory, deletes that, and answers with the limits only.

- Everything above holds: when somebody looks, for one's own login, once a minute, with the same switch. Without the sign-in service nothing changes, and the limits are those of the last turn.
- The program may take 20 seconds instead of five, and at most four run at once.
- The CLI only looks at a login that has the empty file `…-session` beside it, as `agy login` leaves it. Otherwise it asks to sign in without a word to Google.
- It may renew the access token. The new one is deleted with the HOME, and the stored login goes on working (0032).
- It asks to sign in also when it cannot reach Google. So the page says that live numbers are unavailable, and not that the login was refused.
- It names no plan. The name that a turn reported stays.

**Alternatives.** _A tiny request to the model with the setup token,_ whose answer has the limits in its headers: works for Claude Code, but it starts a use of the plan that nobody asked for, outside of the vendor's program. _Storing the full login of Claude Code:_ it could read its limits, but it has to be renewed again and again, and copies on several machines could end each other's. _Starting the CLI for each look:_ a machine or the CLIs in the api, for a number. _Asking on a timer:_ uses the logins of people who are not there.

**Consequences.** Any of this can stop working without notice, and then the numbers of the last turn stay, with a sentence about it. These addresses are not documented by the vendors. Operators must check the vendor's terms, as for stored subscriptions in general ([0008](0008-harness-auth-modes.md)), and an installation that wants no risk turns the setting off. For Claude Code nothing changes until Anthropic lets setup tokens read their limits. Each question that is really asked is in the audit log, as a use of the secret with the purpose `limits`.

The request to Codex was compared with what the CLI sends to a stand-in for its server. It was not tried with a real login.
