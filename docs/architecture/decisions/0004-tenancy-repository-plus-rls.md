# 0004 · Tenancy enforced in repositories and by row-level security

**Status:** accepted · 2026-12-29

**Context.** Tenant isolation gates shared rollout. A single missed `where organization_id = …` must not leak data.

**Decision.** Shared tables with `organization_id` on every tenant-owned row. Two layers: repositories require a tenant context for every call, and PostgreSQL row-level security policies on every tenant table compare `organization_id` with a transaction-local setting. The application role cannot bypass policies. A missing setting matches no rows.

**Alternatives.** Schema or database per tenant: strongest separation, but migrations, connection pooling and cross-tenant operations (clocks, reconciliation) become costly, and tenant count is expected to grow. Application-level checks only: one bug away from a leak. Row-level security only: works, but errors surface as empty results instead of clear failures, and query plans need the explicit predicate anyway.

**Consequences.** Every request and job runs in a transaction that sets the context. Cross-tenant loops need narrowly scoped functions or a separate role. A test asserts isolation for every tenant table, and a check fails the build for a tenant table without a policy.
