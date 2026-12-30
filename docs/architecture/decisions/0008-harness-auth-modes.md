# 0008 · Harness adapters declare permitted authentication modes

**Status:** accepted · 2026-12-29

**Context.** Users want to connect a subscription once and use it in every session. Tried with the real CLIs, this works technically for all three harnesses. Vendors' terms for subscriptions differ and change, and they may restrict who can store a login or use it unattended. Whether a deployment may do so is therefore for its operator to decide, not for the code. The first use is personal.

**Decision.** Each harness adapter declares its authentication modes (`api_key`, `subscription_stored`, `subscription_in_session`) and, per mode, whether it may be used for unattended work. A platform setting enables modes per deployment; stored subscriptions are off by default (`YOKE_ALLOW_STORED_SUBSCRIPTIONS`), and operators must check the vendor's terms before turning them on. Credentials are stored through the secret store as the user's own, never shared across users, and injected per turn. The dashboard shows only enabled modes and explains disabled ones.

**Alternatives.** Hard-code API keys only: safest, but removes a capability that is wanted in a single-user deployment. Allow everything: an operator could store logins without having looked at the vendor's terms, at the risk of suspended accounts.

**Consequences.** A personal deployment can turn on stored subscriptions knowingly. A shared deployment starts conservative. Turning a mode on later is a settings change, not a redesign. Quota exhaustion (seen with Antigravity) is surfaced as an account status.
