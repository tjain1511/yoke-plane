# 0011 · Envelope-encrypted secret store behind an interface

**Status:** accepted · 2026-12-29 · extended by [0017](0017-dynamic-secret-sources.md)

**Context.** The platform stores provider credentials, connector credentials and harness logins. The offline path must work with no external service. The owner plans to source some credentials from Vault and AWS IAM at application level and pass them to sessions as environment values.

**Decision.** A `SecretStore` interface with `put`, `resolve`, `rotate` and `revoke`, addressed by opaque IDs. The first implementation encrypts each value with its own AES-256-GCM data key, wrapped by a key-encryption key provided out of band. Resolution happens only in the worker and gateway at the moment of use. A second kind of entry is a **dynamic source** (for example "Vault path X" or "assume role Y"): resolving it calls the external system and returns a short-lived value. Either way the result is injected per turn.

**Alternatives.** Vault from day one: correct for production, but makes the offline path depend on another service. Plain columns: unacceptable. Provider-native secret features (Daytona's `secrets` field): not portable across providers.

**Consequences.** One code path for static and dynamic secrets. Expired tokens are handled naturally, because nothing is cached past a turn. A turn longer than a credential's lifetime needs the planned in-VM credential endpoint.
