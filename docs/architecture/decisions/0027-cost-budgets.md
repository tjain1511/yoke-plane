# 0027 · Budgets for money are checked twice and may be overshot by what runs

**Status:** accepted · 2026-12-30 · builds on [0023](0023-reported-cost-and-limits.md)

**Context.** Turns with an API key cost money, and an organization wants to limit it by month. What a turn costs is only known when it ends: no harness says beforehand how many tokens it will use. A subscription has a fixed price.

**Decision.**

- **Three settings, one unit.** A limit for the organization, one for each project and one for each person, in millionths of a US dollar as costs are stored, with the scopes, locks, history and audit of every setting. The most restrictive one that is used up counts. A person can lower their own, never raise it.
- **Only money counts.** The sum is that of the usage report for turns with API keys in the calendar month (UTC) in which they ended. What subscriptions would have cost at the list price never counts, and their turns are never refused.
- **Checked twice, like the machine hours.** When a message is accepted, so that people hear it at once, and again in the transaction that sends the turn to its machine. Many messages can be accepted while the budget still has room; the second check sees every turn that has ended by then and refuses the rest.
- **What runs goes on.** A budget is used up when the cost reaches it. Each session can have one turn running at that moment, and those end normally, so the month can end above the limit by what they cost.
- **Told before it stops.** At 80% and at 100% the session whose turn got there says so in the chat, once for each. It names the share, not the amounts of the organization. The threshold is fixed.
- **Turns without a price** are not in the sum, because nobody knows what they cost. The usage page says how many there are. A price that is added later also counts for them.

**Alternatives.** _Reserving an estimate for each turn that starts:_ would bound the overshoot, but an estimate is wrong by orders of magnitude in both directions, and would refuse turns that fit. _Stopping running turns at the limit:_ loses work that is already paid for; the vendor still bills it. _A counter that is updated with each turn:_ faster to read, but a second truth beside the usage records that prices added later would not reach. _Refusing models without a price while there is a budget:_ safer for the money, and surprising: a new model would not work until somebody has added its price.

**Consequences.** A budget is a brake, not a guarantee. Who needs a hard limit sets one with the vendor too. With a budget set, each check adds up the month's usage of the organization, project or person from an index; nothing is read when no budget is set. Costs are list prices or what the harness says ([0023](0023-reported-cost-and-limits.md)), so the limit is one on that estimate.
