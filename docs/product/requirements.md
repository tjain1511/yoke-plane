# Product requirements

A condensed, numbered statement of what the product must do, drawn from `README.md`, `AGENTS.md`, `docs/Managed-Agents-Architecture.md`, `docs/Provider-Onboarding.md` and the owner's later instructions. The numbers are stable: a requirement keeps its own, so they are not in order. What is not met yet is marked; [current state](../progress/current-state.md) has the evidence for the rest.

## Sessions and compute

- R1. A user can run several sessions at once across approved harnesses and providers. Each active session has its own VM; two sessions never share one.
- R2. A session is a durable conversation. Messages are stored outside compute, scoped by organization, owner and session.
- R3. Idle timeout (default 15 minutes) pauses compute and keeps the disk. User input and agent or background work prevent it; a passive connection does not.
- R4. Maximum VM lifetime (default 7 days) counts from creation including paused time and destroys the VM, disk and checkpoints even during work. Nothing extends it.
- R5. After expiry the next message provisions fresh compute under the same session ID with only retained messages as context. Nothing else returns.
- R5a. A user can move a session to another provider profile between turns. The conversation moves; the old machine and its files do not, and the web app says so before.
- R6. Background work continues when the dashboard or a remote client disconnects.
- R7. Every harness presents the same conversation, progress, approvals, costs, logs, outputs and lifecycle controls. VM status, time to expiry and work that will be lost are visible.
- R32. People choose the model, its reasoning effort and the permission mode (`auto`, `ask`, `plan`) in the chat, also in the middle of a conversation. Settings give the defaults and limit the choice. `auto` is the default. The modes are about the agent's own tools on the machine; for connectors see R13a.
- R31. A person sees at any moment what happens in a session: which subagents and background tasks run, what each does, how the finished ones ended, and whether the agent itself works, waits or is idle; also after a reload. Where a harness does not report something, the page says so or shows nothing.

## Pluggability

- R8. Initial harnesses: Claude Code, Codex, Antigravity. Initial providers: Daytona, AWS EC2, Railway. Adding one does not change the dashboard contract.
- R9. Providers are selected by capability; an incompatible request is rejected before launch. Isolation or network restrictions are never silently downgraded.
- R10. Provider accounts, credentials, regions, boot images and defaults are configured from the dashboard with no source edit, environment change or restart.

## Connectors

- R11. A user can register any compatible MCP server (remote HTTP or approved stdio) from the web app without a release, vendor-specific code or manual harness configuration.
- R12. Personal registrations are private by default; admins can publish shared definitions. Sharing a definition never shares a login.
- R13. Each tool call is authorised separately, bound to organization, user and session. Revocation blocks the next call, including in running sessions.
- R13a. A connector's rule (allow, ask, deny) counts in every permission mode. `auto` never runs unasked what the connector says to ask about. Whoever is asked can allow a tool once, for the session, or always. The page of a connector shows what really happens.
- R14. An unavailable connector does not block unrelated tools. Tools are the baseline; other MCP features need explicit checks.
- R33. Skills are generic in the same way: written or imported once, chosen for a session, and used by every harness. They give the agent instructions, not rights.
- R34. Plugins bring skills, commands, subagents, hooks and MCP servers together, and work with every harness as far as it has these. Whoever adds one sees what it runs and agrees to it, again when that changes. A plugin gets no rights: rules, approvals and modes apply as without it.

## Identity, tenancy and settings

- R15. Sign-in by work email, organization link or invitation; SSO-only organizations route to their OIDC provider (not built: an installation has one provider for all its organizations). All routine actions are possible in the browser.
- R16. Roles per organization; permissions enforced identically by UI, API, webhooks and the external MCP endpoint. A viewer cannot open a shell or approve a write.
- R17. Every variable behaviour is a named, typed setting with platform, organization, project, user and session scopes, locks enforced in the backend, audit and rollback. The web app shows where each value comes from and what a change does before it is saved.
- R18. Tenant isolation covers messages, disks, browser profiles, secrets, network routes and budgets.

## Credentials and access

- R19a. A person sees what their turns used, by model: money for API keys, tokens for subscriptions, never mixed; and how full the limits of their own plans are: of now where the vendor says it, otherwise with the age of the number.
- R19. Provider API credentials and native harness subscriptions are supported. Storing subscription logins is off by default, and operators must check the vendor's terms before turning it on. Personal logins stay separate from organization credentials.
- R20. Round-robin selection across a user's own eligible accounts for API-created sessions, chosen once per session, atomically.
- R21. Secrets are entered once, stored server-side, referenced by opaque ID, and never appear in the browser, logs, exports, source control or VM images.
- R22. Application-level tokens (Vault, AWS IAM and similar) are passed to session VMs as secret environment values, read anew for every turn.
- R23. Remote access by SSH, VS Code Remote SSH, web terminal and VNC desktop, with private port forwarding, for authorised users.
- R24. Decisions, account references, usage, tool calls and remote access are audited with sensitive values redacted. Destruction is verified; incomplete cleanup is retried.

## Automation

- R25. Sessions can be created from the dashboard, the API, verified webhooks and an external MCP server, under the same policies.
- R26. API and webhook requests are idempotent; duplicate deliveries do not provision twice.

## Interface and engineering

- R27. A proper, fully functional web chat is the main way to use a session, built on an established UI library. Starting a chat takes a message and Enter: every other choice is made already and can be changed beside the text: who does the work (harness, model, permission mode) in the composer, where it runs and what it can reach (repositories, compute provider, connectors, skills, plugins, connections, project) in one line below it. Messages are written and shown as Markdown, and can be copied.
  The header of a session has its title, what it does, the status of the machine, the terminal and the actions. Everything else about it is in one panel on the right, with the tabs **Overview**, **Files**, **Changes** and **Access**. Something is there only when the session has it, and in one place only. A button in the header opens and closes it, and nothing of it is there while it is closed. From 1024 px on it is beside the conversation, and the browser remembers for each person whether it is open, with which tab and how wide. On narrower screens it is a sheet. [The panel of a session](session-panel.md) says what is where, and why.
  Images can go with a message: chosen, pasted or dropped. They are uploaded at once, shown small above the text with a way to remove them, and small in the conversation, where they open larger. Where the harness, the model or a setting takes none, the button stays and says why.
- R28. Responsive, keyboard-navigable, screen-reader-labelled interface with loading, empty, error, success and disabled states; light, dark and system themes with a persisted choice.
- R29. All first-party services, tests and migrations run in Podman-compatible containers; one command brings up the stack; an offline path needs no cloud account.
- R30. TypeScript with strict typing, Node.js, PostgreSQL.
