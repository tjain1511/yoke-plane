# 0023 · Cost is reported or computed, limits only as the CLI reports them

**Status:** accepted · 2026-12-29 · asked for by the owner · builds on [0005](0005-in-vm-runtime-dials-out.md), [0021](0021-model-choice.md) · the part about limits is superseded by [0029](0029-live-limits.md)

**Context.** People want to know what a turn cost with an API key, and how much of a subscription is left. The harnesses say different things about both: Claude Code states a cost, Codex only tokens, Antigravity tokens without a model. A login of a subscription belongs to a person, and the endpoints that vendors' own programs ask for limits are not documented.

**Decision.**

- **One record for each turn and model.** Adapters report `modelUsage`: input, cache reads, cache writes, output and reasoning tokens, and a cost only when the harness states one for this turn. The table `turn_model_usage` keeps it, with the account and its mode at that time on the turn.
- **Cost** is what the harness reported, otherwise computed from the setting `usage.modelPrices`, otherwise none. The source (`reported`, `computed`, `none`) is stored with it. It is fixed when the turn ends. Only what had no price is computed again when a report is read, so a price that is added later fills the gap and a changed price does not rewrite history.
- **Prices we ship** are those of the vendors' public pages, with the day they were read. A model whose price could not be read there, or that one row cannot express, is left out. A missing price is shown as missing.
- **Money is only for API keys.** For a subscription the same amount is called "equivalent at list price", kept in a field of its own, and never added to a cost.
- **Limits** (superseded by [0029](0029-live-limits.md): the vendor is asked when somebody opens them) come only from what a CLI says while it runs a turn. The platform calls no endpoint of a vendor with a user's login, and starts no process and no turn to ask. So a number is as old as the last turn, and the page says how old.
- **Where nothing was reported,** the page shows tokens from our own records and says that Yoke counted them.

**Alternatives.** _Asking the vendors' usage endpoints:_ always current, but undocumented, and a use of the login that its owner did not start. _Computing every cost ourselves:_ one rule for all, but worse than Claude Code's own number, which knows about long prompts and cache lifetimes. _Pricing at reading time:_ simpler, but every price change would change last year's reports.

**Consequences.** A cost is an estimate of a list price, not an invoice: discounts, taxes and tiers are not in it. It was never compared with an invoice, because no API key was available. Use of a plan outside of Yoke Plane shows only after the next turn. Claude Code names no plan, and reports the weekly limit of a single model only when it is nearly used up. When a list price changes, `LIST_PRICES` in `packages/domain` or the setting has to be changed by hand.
