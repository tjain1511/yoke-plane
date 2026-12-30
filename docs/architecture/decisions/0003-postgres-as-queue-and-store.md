# 0003 · PostgreSQL as the only store, including the job queue

**Status:** accepted · 2026-12-29

**Context.** The controller must write intent before every external call and must never lose or double-run a provisioning or teardown step. A message, its turn and the job to run it have to appear together or not at all.

**Decision.** One PostgreSQL instance holds product data, the job queue (`jobs`, claimed with `FOR UPDATE SKIP LOCKED` and a lease), idempotency keys, the per-session event log and the audit log. `LISTEN/NOTIFY` wakes consumers and fans events out to api instances, carrying IDs only.

**Alternatives.** Redis plus a queue library: fast, but the enqueue would not be in the same transaction as the data it refers to, which can lose work or do it twice after a failure; it is also a second stateful service to run and secure. A workflow engine (Temporal): a strong fit for long lifecycles, but heavy for local development and a large dependency to adopt before the lifecycle is proven. Kafka or NATS for events: unnecessary at expected volume.

**Consequences.** Transactional enqueue and one backup story. Queue throughput is bounded by PostgreSQL, which is far above expected load (session lifecycle steps, not per-token work). `events` and `audit_log` are partitioned by month so retention is cheap. If measurement shows contention, the queue is the piece to move first, behind the existing job interface.
