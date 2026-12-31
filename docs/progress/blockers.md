# Blockers and decisions taken by default

Nothing here stops work. Each entry is a question for the owner with the default being built on. Correcting a default is cheap now and more expensive after the milestone named.

| # | Question | Default taken | Revisit before |
| --- | --- | --- | --- |
| B1 | Resolved 2026-12-29: the owner confirmed popular, robust libraries may be used freely. | Radix primitives, Tailwind with our tokens, assistant-ui for chat (ADR 0013, 0014). | closed |
| B2 | Subscription logins: which modes may a deployment store? | Personal deployment may enable stored subscriptions; shared deployments default to API keys only (ADR 0008). | M2 |
| B3 | Resolved 2026-12-29 by a live run: Daytona accepts a timer that reaches past 24 hours after creation, but each call can set at most 24 hours from now. | The worker re-arms the provider timer (`vm.rearm_backstop`) at 75% of what remains. No sandbox has actually been kept past 24 hours. | closed |
| B4 | No latency or cost targets were set. | Record measurements; no pass or fail. | M4 |
| B5 | VPN profiles are in the brief and untested on every provider. | Built for AWS EC2 (decision 0043). Daytona and Railway stay without it until somebody tries whether their sandboxes allow a network interface. | M3 |
| B6 | `master` holds only the initial brief. | Work integrates on `develop`; nothing is merged to `master` or pushed. | any release |
| B7 | OAuth-based connectors need two real test accounts. | Build the OAuth flow against a local test authorisation server; mark real-provider OAuth unverified. | M3 |
| B9 | Budgets for money (M9-05): when to warn, what to do with turns that run, and with subscriptions? | Warn at 80%, fixed. Running turns end normally, so a month can end above its budget. Subscriptions never count and are never refused, and neither are turns without a price stopped (ADR 0027). | real API keys are used |
| B10 | Who may set and see the budget of a person? | One amount for everybody, set by an admin; people can lower their own. Only the person sees their bar. An admin cannot set an amount for one person; the costs by person are on the usage page. | M9-05 is done |
| B11 | How long may a pooled account rest because its harness says so (M9-06)? | Until that time and a minute more, at most 32 days. A time in the past or later than that is ignored. | real API keys are used |
| B12 | Work in repositories (M10-02): what may the product do by itself? | Each session with a git account gets a branch `yoke/{id}-{title}`; the product never commits or pushes on the base branch and never forces; pull requests start as drafts and link to the session; only the owner of a session sees file contents and has the buttons; a paused machine is not started for them. The branch, its name and drafts are settings `git.*`. | sharing the installation |
| B13 | GitLab tokens reach every project of a person. May people use them? | Yes, GitLab is on by default and the page says it. `git.enabledHosts` and `git.allowPersonalTokens` turn it off. | sharing the installation |
| B14 | Bitbucket, and signing in to GitLab with OAuth? | Left out; they fit behind `packages/git-hosts` (ADR 0026). | when somebody needs it |
| B15 | Details of the sidebar that the request for M12-03 left open. | Grouped by day, by project on request. Only the person's own open sessions; admins find everybody's under All sessions. A session never opened before is not unread. Pinned and unread stay out of the audit log. On a desktop there is no top bar at all. Search covers titles, not conversations. See [navigation.md](../product/navigation.md). | M12-02 |
| B16 | Images in chat (M11-01): how many, where, and for whom? | On for everybody. 5 MB for an image and 6 for a message, as settings; never more than 10 MB, 20 images or 8000 pixels a side. Kept in PostgreSQL ([decision 0028](../architecture/decisions/0028-images-in-postgresql.md)) as long as their message. Not sent within a day: deleted; at most 60 such uploads for each person. A new machine is told the names of earlier images, but does not get them. Webhooks and the MCP endpoint take none. | an object store, or a retention rule for messages |

## Needs the owner (cannot be defaulted)

- **B8 · How a cloud sandbox reaches the control plane during development.** The in-VM runtime dials out to the control plane (ADR 0005). With the control plane on a laptop, a Daytona, EC2 or Railway machine has no route to it. Two ways forward, both the owner's call:
  1. Run the control plane somewhere reachable (a small hosted instance with TLS). This is also what any real deployment needs.
  2. A development-only public tunnel from the laptop that forwards only `/runtime/v1/connect` (token-protected, single-use tokens). An automated attempt to build this was stopped by the session's permission check, because it exposes a local service to the internet without the owner present.
  **Resolved 2026-12-29:** the first way, on one EC2 instance ([decision 0020](../architecture/decisions/0020-single-instance-hosted-control-plane.md), [hosted.md](../development/hosted.md)). Machines at Daytona, EC2 and Railway reached it and ran turns of real harnesses (M8-02). A control plane on a laptop is still out of their reach.
- **How long the hosted instance stays.** It costs money while it runs, also without sessions. Default: it stays until the owner says otherwise; [hosted.md](../development/hosted.md#operate) says how to take it down.
- Billing check on Daytona, AWS and Railway for the live runs.
- **Public ports are off by default.** Anybody with the address could use what an agent runs, and certificate logs show the addresses. Default: an admin turns `access.publicPortsEnabled` on (ADR 0038).
- **How long access lasts.** `access.maxGrantSeconds` went from one hour to eight by default, for terminals and ports too, because an editor that loses its connection every hour is of little use (ADR 0039). An organization can set less.
- **SSH is on by default**, for the owner of a session only, and ends with their sign-in. `access.sshEnabled` turns it off.
- **One-time SSH names stay on by default**, because without them nobody has a first click without a key. `access.sshNamesEnabled` turns them off (ADR 0039).
