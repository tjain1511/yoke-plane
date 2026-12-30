# 0001 · TypeScript monorepo with pnpm workspaces

**Status:** accepted · 2026-12-29

**Context.** The product has several processes (api, worker, gateway, runtime, web) that must agree exactly on payload shapes, event types and state machines. The owner requires TypeScript with strict typing on Node.js.

**Decision.** One repository, pnpm workspaces, `apps/*` for deployables and `packages/*` for shared code. TypeScript strict mode with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, ESM throughout, Node 22. Shared schemas live in `packages/contracts`; import direction between packages is enforced by lint.

**Alternatives.** Separate repositories per service: clean ownership, but contract drift between five processes is the main risk here and one team builds all of them. Nx or Turborepo: useful caching later, not needed to start; plain pnpm scripts are enough and can be wrapped later. npm or yarn workspaces: pnpm's strict dependency isolation catches undeclared imports.

**Consequences.** A contract change is one commit across producer and consumer. Builds are simple until the repository is large. Every package must declare its dependencies explicitly.
