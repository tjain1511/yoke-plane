# 0002 · Fastify, zod contracts and Kysely on the server

**Status:** accepted · 2026-12-29

**Context.** The api needs typed request validation, streaming responses (SSE), WebSocket upgrades for the runtime, and a plugin model for auth and tenancy context. Data access must make tenant scoping hard to forget and keep SQL visible, because row-level security, partial indexes and `SKIP LOCKED` matter here.

**Decision.** Fastify 5 for HTTP. zod schemas in `packages/contracts` are the single definition of every payload and are used for validation and types. Kysely as a typed query builder over `pg`; migrations are plain SQL files run by a small runner in `packages/db`.

**Alternatives.** NestJS: more structure than this codebase needs and decorators fight strict ESM. Express: weaker typing and schema story. tRPC: excellent inside the monorepo, but the product needs a public HTTP API and webhooks, so plain HTTP with shared schemas serves all callers. Prisma or Drizzle: Prisma hides SQL and its migrations do not express policies and partial indexes well; Drizzle is close to Kysely, and Kysely was chosen for leaving schema entirely to SQL migrations. An ORM with identity maps: not wanted in a system that leans on database constraints.

**Consequences.** SQL features are used directly. Database types are maintained beside migrations (generated from the live schema in CI to catch drift). No lazy-loaded object graphs; repositories return plain data.
