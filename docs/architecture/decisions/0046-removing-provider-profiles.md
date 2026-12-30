# 0046 · A deleted provider profile is removed after its provider was cleaned up

**Status:** accepted · 2026-12-31

**Context.** A provider profile could be disabled but not removed, so unused ones and their stored credentials stayed. Sessions, machines, usage records and webhooks refer to profiles, and a machine can only be found and destroyed with the credentials of its profile.

**Decision.**

1. **Refused while something needs it:** a machine that is not destroyed (paused ones count), a queued or running turn, a webhook, or a setting that names it as default or allowed profile. The answer says which. Hourly rates may stay, because past costs are calculated from them.
2. **A profile without history** is erased in the request, with its versions and credentials. One with history, for which no machine was ever requested, is marked as removed in the request, and its credentials are revoked.
3. **Any other profile is removing first.** No session can use it. The reconciler lists the platform's machines at the provider with every distinct configuration of its versions that ever passed validation, and destroys those that no live machine row explains. Once all listings and destroys succeeded, the grace period was over before they began, and no machine was too young to judge, it revokes the credentials and marks the profile as removed.
4. **Removed profiles stay in the database,** so old sessions and usage reports show their name. The name is free for a new profile from then on.
5. **Remove anyway** ends the cleanup, after a warning about what may remain at that provider. The request, the finished removal and Remove anyway are in the audit log.
6. **Whatever starts to refer to a profile takes a lock** that a delete waits for, so nothing gets past the checks at the same moment.

**Alternatives.** _Delete only profiles that were never used:_ very safe, but used ones could never go. _Destroy the machines and clear the references with one click:_ people lose files.

**Consequences.**

- The credentials must stay valid at the provider until the removal is finished. The settings page says so. If the provider cannot be asked, the page shows the error and the cleanup keeps trying.
- Enabling a version gives earlier versions its credential. If a key was ever replaced by one of another provider account, machines left in the old account cannot be searched for. The confirmation says so.
- After Remove anyway, leftover machines at Daytona and Railway should expire by themselves, which can take days. Stopped instances at AWS EC2 do not, and somebody has to terminate them.
- The migration replaces the unique constraint on the names of profiles in the same release. The api and worker of the previous release must be stopped before it runs.
