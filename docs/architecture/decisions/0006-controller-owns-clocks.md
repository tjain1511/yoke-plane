# 0006 · The controller owns idle and lifetime clocks

**Status:** accepted · 2026-12-29 · extended by [0050](0050-machines-without-messages.md)

**Context.** The product rules: idle pause after 15 minutes without user input or agent work; destruction 7 days after creation regardless of activity or resume; a passive connection does not count as activity. Measured on the providers: Daytona pauses a sandbox whose agent is working, keeps one awake for a passive SSH session and moves the deadline on resume; Railway sleeps a working sandbox and has no lifetime setting; EC2 has no timers.

**Decision.** Both deadlines are columns on the machine row, computed from platform-recorded activity and from the settings in effect when the machine was requested. A worker loop acts on them. Activity is: user messages, approval answers, authorised interactive reconnects, and runtime heartbeats reporting work. Provider timers are set only as a backstop a little beyond the platform deadline and re-armed where a provider's ceiling is lower.

**Alternatives.** Use provider timers and accept their semantics: breaks the stated rules on every provider tested. Keep VMs awake with synthetic provider activity: hides the problem and still cannot hold a fixed lifetime.

**Consequences.** Behaviour is identical on every provider and testable with a fake clock. The controller must be running for pauses to happen on time; the backstop limits the damage if it is not. Late enforcement of about a clock-loop interval is expected and documented.
