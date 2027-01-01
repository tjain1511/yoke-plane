# Infrastructure

## Local development

Everything runs in containers under Podman Compose. No host language runtime is needed.

```mermaid
flowchart LR
    subgraph compose[podman compose]
        pg[(postgres)]
        mig[migrate · one-shot] --> pg
        seed[seed · one-shot] --> pg
        api --> pg
        worker --> pg
        gateway --> pg
        web --> api
        idp[dex]
        api --> idp
    end
    dev([Developer]) -->|127.0.0.1:5173| web
    dev -->|127.0.0.1:8080| api
    dev -->|127.0.0.1:2222, ssh| api
    signin[sign-in · on request]
    api -.-> signin
```

| Service | Port (localhost only) | Notes |
| --- | --- | --- |
| web | 5173 | Vite dev server, proxies `/api`, `/auth`, `/oauth`, `/hooks` and `/mcp` to api |
| web-demo | 5174 | the web app with invented data, with the profile `demo` only |
| api | 8080, 2222 | hot reload; 2222 is SSH to session machines |
| sign-in | none | with the profile `sign-in` only |
| gateway | 8090 | hot reload |
| postgres | 5433 | named volume |
| idp (Dex) | 5556 | static development users |
| worker | none | hot reload |

Rules carried from the engineering contract and from running the stack on macOS and Linux:

- Non-root users in every image, read-only root filesystems where the service allows, all capabilities dropped, no privileged mode, no container-engine socket.
- Health checks are script files, not inline commands, because Compose providers quote inline commands differently.
- Test output uses a fixed reporter, because some providers attach a terminal.
- Works on a macOS Podman machine and on rootless Linux (which needs `dbus-user-session`, `libpam-systemd` and lingering for the user).
- Named volumes hold data; `down` keeps them, `down -v` is the documented destructive reset.
- The offline path uses the fake harness, the local compute provider and Dex. Live providers need an explicit profile and budget.

Commands are in [../development/setup.md](../development/setup.md).

## Images

- `deploy/containers/Containerfile.dev` — one development image with the toolchain; source is bind-mounted, dependencies live in named volumes.
- `deploy/containers/Containerfile.prod` — multi-stage; one small runtime image per app, pinned base image, non-root.
- **`APP=proxy` and `APP=idp`** of the same file are Caddy and Dex with the configuration of the hosted stack.

There is no prepared image for session machines. The worker carries the bundled runtime in its own image (`/opt/yoke/runtime/main.mjs`) and installs it, Node.js and the harness CLIs on each new machine; see [hosted.md](../development/hosted.md#provider-profiles-for-real-harnesses).

## Hosted on one machine (as built)

`deploy/compose/hosted.yaml` runs the production images on one machine, for work with real providers ([decision 0020](decisions/0020-single-instance-hosted-control-plane.md), [how to](../development/hosted.md)). Caddy ends TLS. Besides its ports only 2222 is published, for SSH, which the api serves itself:

| Path | Goes to |
| --- | --- |
| `/api/`, `/auth/`, `/runtime/`, `/hooks/`, `/mcp/`, `/oauth/` | api |
| `/gateway/mcp/v1/sessions/` | gateway, without the first part; nothing else below `/gateway/` |
| `/dex/` | Dex |
| `/metrics`, `/internal/` | refused |
| everything else | web |
| any path at `*.<YOKE_PORTS_HOST>` | api, with a certificate made at the first visit |

## Production topology (target)

```mermaid
flowchart TB
    lb[TLS load balancer]
    lb --> web_s[web · static]
    lb --> api_s[api × N]
    lb --> gw_s[gateway × N]
    api_s & gw_s & wk[worker × M] --> pgp[(PostgreSQL primary + replica)]
    wk --> providers[(Provider APIs)]
    vms[Session VMs] -->|WebSocket out| lb
    vms -->|MCP out| lb
    kms[[KMS / Vault transit]] --- api_s & wk & gw_s
```

- **api** and **gateway** are stateless behind a load balancer. Runtime WebSockets and SSE streams are long-lived, so instances drain on deploy; clients and runtimes reconnect and resume by sequence number.
- **Terminals and ports** need the browser's and the machine's socket in the same api process. With more than one api, give each `YOKE_API_INSTANCE_URL`, an address that leads machines to exactly that one. Proxies in front must forward WebSocket upgrades below `/api/v1/` and leave idle connections open, as `deploy/containers/web.conf.template` does.
- **Pages of ports** need `YOKE_PORTS_URL`, a wildcard DNS name for it, certificates (one wildcard, or one for each name with `/internal/ports/certificate` of the api as the check), and a proxy that passes `*.<that host>` to the api with its `Host` and with WebSocket upgrades. Use a domain that nothing else shares. See [ADR 0038](decisions/0038-ports-in-one-click.md).
- **SSH** needs `YOKE_SSH_URL` and a TCP port that leads to an api (`YOKE_SSH_PORT`, 2222). With more than one api, `YOKE_API_INSTANCE_URL` counts here too. `/internal/` of the api must not be reachable from outside.
- **worker** instances coordinate only through PostgreSQL (job leases, advisory locks for singleton loops). Any number may run.
- **PostgreSQL** is the one stateful dependency: a managed instance with point-in-time recovery. Read replicas serve audit and list queries when needed.
- The control plane needs no inbound route to session VMs, so VMs can sit in private networks with outbound access only.

## Scaling notes

| Pressure | First response |
| --- | --- |
| Many concurrent streams | More api instances; fan-out uses `LISTEN/NOTIFY` per session with a polling fallback |
| Event write volume | Batched inserts per runtime frame; monthly partitions; move deltas to coarser granularity |
| Many active sessions | More workers; the clock query is index-only |
| Queue contention | `SKIP LOCKED` scales to thousands of jobs per second; revisit only if measured |
| `NOTIFY` payload limits | Notifications carry IDs only; data is read from tables |

## Observability

- **Logs:** structured JSON (pino) with request ID, organization ID, session ID and job ID. Secrets are redacted before output.
- **Request ID (as built):** one ID follows a request from the api into the job payload, the worker, the `turn.start` frame (`requestId`), the runtime's logs and the gateway's calls; it is stored in `turns.request_id`. This stands in for traces, which are not built.
- **Metrics (as built):** each of api, worker and gateway serves `GET /metrics` in the Prometheus text format (`prom-client`), not OTLP: request and job latency and retries, turn duration, provisioning time per provider, machine end reasons, reconciler findings, approval waits, plus counts read through three `security definer` functions (`count_sessions`, `count_live_machines`, `measure_jobs`). No label names an organization, a person or a session. With `YOKE_METRICS_TOKEN` set the endpoint needs that bearer token; without it only loopback requests that no proxy forwarded are answered. The list and suggested alerts are in `docs/development/operations.md`. No Prometheus has scraped it yet.
- **Health:** every service has `/healthz`; the api and the gateway also have `/readyz`, which needs the database. [operations.md](../development/operations.md) says what each tells.
- **Alerts worth having first:** machine in `destroying` longer than 10 minutes; provider machine with our tag and no database row; job retried more than five times; budget threshold crossed.

## Configuration

Service configuration is environment variables validated at start by `packages/config`; a service refuses to start on invalid configuration. `.env.example` documents those of the development stack, and [hosted.md](../development/hosted.md#settings-of-the-installation) those of the hosted one. Product behaviour that varies by organization is not environment configuration: it lives in the typed settings registry and is edited in the dashboard.

The end-to-end stack (`deploy/compose/e2e.yaml`) adds what the scenarios need and nothing else publishes: a receiver for outbound events, an MCP server with its own OAuth authorization server, and `web-nginx`, which runs the production nginx configuration so that the forwarding of `/api/`, `/auth/`, `/oauth/`, `/hooks/` and `/mcp/` is checked as production serves it. The development server of the web app forwards the same paths.
