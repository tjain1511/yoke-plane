# Managed Agents

**One dashboard, many isolated sessions.** Each user can run multiple sessions concurrently across approved harnesses and infrastructure providers. A session is a durable conversation. Each active session has one dedicated VM or microVM. Two sessions never share a VM, even when they belong to the same user.

## Web app and sign-in

The responsive web app is the primary interface. All routine sign-in, configuration, approvals and session actions must be accessible in the browser. External identity providers may complete their own sign-in or consent screens. Return users to the requested authorized view.

1. **Sign in.** Start from a work email, organization link or invitation. Discover the allowed login methods. Route SSO-only organizations to their configured OIDC provider and enforce their MFA policy. Offer direct sign-in and recovery only when permitted.
2. **Choose context.** Verify identity and active membership. Open the only eligible workspace or present an organization picker. Show the active organization and project throughout the app. Recheck permissions and clear the previous tenant’s view on switch.
3. **Connect and run.** Review connected accounts and repository permissions. Select a harness, model, compute and network profile. Show inherited settings, locked values, estimated cost and VM expiry before launch.
4. **Handle exceptions.** Provide retry, request access and switch-organization paths for expired invites, failed SSO or missing permissions. Reauthenticate on web session expiry. Sign-out closes interactive access. Authorized background jobs follow their own lifecycle.

Use a consistent session list, conversation and remote controls across harnesses. Support keyboard navigation, visible focus, screen-reader labels, responsive layouts and text status indicators. Provide loading, empty, error and confirmation states.

## Configuration contract

Every platform-owned behavior that can vary has a named, typed variable in a versioned registry. The web app, API, webhooks, workers and provider adapters use the same resolved settings. Keep defaults out of provider-specific code. Each definition declares its unit, default, valid values, allowed scopes, edit permissions, sensitivity and when changes take effect.

**Precedence.** Platform → organization → project → user → session. The most specific permitted value wins within inherited limits. Reject disallowed overrides and unsupported provider capabilities. Mandatory isolation, tenant checks and secret protection cannot be disabled.

| Area | Example variable names | Behavior |
| --- | --- | --- |
| Access | `auth.sso_required`, `auth.providers`, `auth.mfa_policy`, `roles.grants` | Organization controls sign-in methods and permissions. |
| Compute | `vm.provider`, `vm.image`, `vm.region`, `vm.cpu`, `vm.memory_gib` | Select an approved, compatible profile. |
| Lifecycle | `vm.idle_timeout`, `vm.max_lifetime`, `history.retention` | Default to 15 minutes and 7 days for the VM. Manage chat separately. |
| Harness | `agent.harness`, `agent.model`, `auth.account_ref`, `routing.strategy` | Select supported authentication and optional API round robin. |
| Integrations | `github.repositories`, `mcp.tools`, `identity.role_ref`, `network.vpn_profile` | Restrict repositories, tools, roles and routes. |
| Operations | `remote.methods`, `webhooks.enabled`, `limits.sessions`, `budget.monthly`, `audit.retention` | Set remote permissions, triggers, quotas and retention. |

**Settings workflow.** Search by name, inspect the effective value and its source, edit permitted overrides, validate, preview affected sessions and publish. Audit changes and support rollback. Keep secret references in settings and raw values in a credential store. Record the configuration version used at launch. Recheck revoked permissions immediately.

## Session experience

Users create sessions from the dashboard, API, verified webhooks or the external MCP server. Every harness presents the same conversation, progress, approvals, costs, logs, outputs and lifecycle controls. Show VM status, time to expiry and any work that will be lost. Distinguish task completion from VM destruction.

Authorized users can connect through SSH, VS Code Remote SSH, a web terminal or a VNC desktop with browser control. Support private port forwarding and browser automation. Background work continues after the dashboard or remote client disconnects.

## Two independent clocks

The example below uses platform defaults. Resolve both timers from the effective configuration when provisioning the VM.

| Product default | Behavior |
| --- | --- |
| Idle timeout · **15 minutes** | Pause compute and retain the private disk. Before expiry, a message or authorized reconnect resumes the same VM. |
| Maximum VM lifetime · **7 days** | Count from VM creation, including paused time. Destroy the VM, disk and session checkpoints at expiry, even during active work. Activity and resume never extend this deadline. |
| Conversation retention | Store messages outside the VM, scoped by organization, owner and session. Apply the organization’s retention policy independently of VM expiry. |

### Updated session lifecycle

```mermaid
flowchart TD
    newSession("New Session") --> vm("Isolated VM")
    vm --> running("Running Agent")
    running -->|"15 minutes idle"| paused("Paused VM")
    paused -->|"Activity before expiry"| running
    running -->|"7 days expired"| destroy("Destroy VM and Storage")
    paused -->|"7 days expired"| destroy
    destroy --> retained("Conversation Retained")
    retained -->|"New message"| fresh("Fresh VM")
    fresh -->|"Restore messages only"| running
```

**After expiry**, opening the transcript requires no compute. The next message triggers a new authorization check and fresh provisioning under the same session ID. Only retained messages carry over as context. Never restore the old filesystem, snapshots, processes, browser state, credentials or tool sessions. Fetch approved repositories again and issue new grants. Users must push changes or export permitted artifacts before expiry.

**Idle rule assumed for this design.** User input and active agent or background work prevent idle pause. A passive connection or keepalive alone does not. The maximum lifetime always wins.

## Architecture and boundaries

| Component | Responsibility |
| --- | --- |
| Identity and policy | Resolve OIDC identity, active organization, user and project on every request. Combine role-based access with explicit user and resource grants. Switching organizations triggers a fresh check. |
| Session controller | Persist ordered messages outside compute, deduplicate API and webhook retries, and serialize VM creation per session. Enforce quotas, both timers and cleanup across providers. |
| Harness adapters | Translate prompts, progress, tool requests, approvals, interrupts and results into one dashboard interface. Select the harness, model provider and supported authentication independently. |
| Infrastructure adapters | Select managed or customer-hosted compute by region, isolation, container support, pause, storage, networking and remote access. Reject incompatible providers. Run project containers inside the session VM. |
| Integration gateway | Give every harness the same MCP connector catalog. Authorize each tool call separately. The external MCP server controls sessions through the same policies as the dashboard. |

## Shared MCP connectors

**Register once, use across supported harnesses.** Users can add any compatible MCP server from the web app without a platform release, a vendor-specific integration, a repository change or manual harness configuration. Personal registrations are private by default. Organization admins can publish shared definitions to selected groups. Sharing a definition never shares a personal login.

- **Connect.** Enter a remote Streamable HTTP URL or an approved stdio launch command, arguments and package version. Choose authentication, provide secret references or complete OAuth, test the connection and preview discovered tools. Run stdio processes inside the isolated session with explicit filesystem, network and secret permissions.
- **Discover.** Negotiate capabilities, list tools dynamically and namespace duplicate names. Refresh after a change or reconnect. Expose only permitted tools. Report unsupported transport, authentication, protocol or optional capabilities in the UI. Tools are the common baseline. Resources, prompts and other features require explicit compatibility checks.
- **Deliver.** The platform owns one adapter per harness. It configures the session’s gateway endpoint or local bridge automatically. Adding a server requires no new adapter. Keep the external session-management MCP endpoint separate from the tools available to agents.
- **Enforce.** Bind calls to organization, user and session. Validate destinations against network policy, use separate upstream credentials and apply approvals before sensitive calls. Revocation blocks subsequent calls, including from existing sessions. Audit outcomes without secrets. An unavailable connector must not block unrelated tools.
- **Configure.** Version transport, endpoint or launch specification, authentication reference, sharing scope, tool policy, timeout and refresh rules. Treat metadata returned by a server as untrusted. Keep secrets out of repository files and shared templates.

**Acceptance test.** Register a previously unseen standards-compatible server and invoke its newly discovered tool in each supported harness. Verify the correct identity and result, then revoke access and confirm denial without modifying product code or per-harness files manually.

## Authentication and account selection

Support provider API credentials and native harness subscriptions where the provider permits the intended use. Keep personal logins separate from organization credentials. Resolve every webhook to an authorized owner and organization.

For API-created sessions, users can opt into **round-robin selection** across their own eligible accounts for the requested harness in the active organization. For example, three new Claude sessions use account 1, account 2, then account 1. Select once per session, atomically, so simultaneous requests and retries cannot double-allocate a turn. Record the account reference only. Revalidate it before issuing fresh credentials.

Skip revoked, unavailable or unauthorized accounts. If none qualify, hold the request and explain why. Never select another user’s account, bypass provider limits or assume an interactive subscription permits automation.

## Security and governance

- **Tenant isolation.** Separate messages, disks, browser profiles, secrets, network routes and budgets. Check shell access, desktop takeover, repository writes and private routes independently.
- **GitHub and tools.** Limit installations to approved repositories. Default to read-only, grant writes explicitly and use short-lived tokens. Import internal findings only from approved sources.
- **Identity and networking.** Broker temporary AWS IAM and Vault grants. Restrict VPN routes and outbound destinations by organization, user and session. Block cross-session traffic. Keep reusable images free of secrets.
- **Audit and cleanup.** Record decisions, account references, usage, tool calls and remote access with sensitive values redacted. Revoke grants, close tunnels and verify destruction on expiry or explicit deletion. Retry incomplete cleanup. Review compute, model and connector providers separately before granting access to private data.

## Yoke Plane implementation scope

Target Claude Code, Codex and Antigravity with Daytona, AWS EC2 and Railway. All first-party components must run in Podman containers. Use a dedicated VM per agent session. Configure provider connections, secret references, regions, boot images and snapshots through [dashboard settings](Provider-Onboarding.md). See the [engineering contract](../AGENTS.md) for packaging and rollout checks.
