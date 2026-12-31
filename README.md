<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg">
  <img src="assets/brand/logo.svg" alt="Yoke Plane" width="320">
</picture>

# Yoke Plane

A control plane for coding-agent sessions, for several organizations. A person opens a session in the web app; it gets an isolated machine of its own, a harness runs in it, the conversation is streamed back, and the platform pauses and destroys the machine on its own schedule. Harnesses, compute providers and connectors (MCP servers) are pluggable.

## Start

Needs Podman with a Compose provider, on macOS (a running Podman machine) or Linux. Node, a database and cloud accounts are not needed: the default stack runs offline, with a scripted harness and local machines.

```sh
podman compose up -d --build          # start the product at http://127.0.0.1:5173
podman compose run --rm --build gate  # quality gate: format, lint, types, tests, build
e2e/run.sh                            # end-to-end walk-through, in a project of its own
podman compose down                   # stop; keeps the database
```

Sign in as `admin@example.test` with the password `password`. [Development setup](docs/development/setup.md) has the other accounts, the services, database commands and resets.

Live tests with real providers and harnesses are billable. They need `.env.live` (copy [.env.live.example](.env.live.example); it is gitignored) with an explicit budget, see [testing](docs/development/testing.md#live-tests).

## Harnesses and providers

What ran with real accounts:

| Harness | Daytona | AWS EC2 | Railway |
| --- | --- | --- | --- |
| Claude Code | yes | yes | yes |
| Codex | yes | not tried | not tried |
| Antigravity | yes | not tried | not tried |

[Current state](docs/progress/current-state.md) says what was verified and what was not. Machine charges, API fees and subscriptions are separate.

Harnesses run with an API key or with a person's own subscription. Storing subscription logins is off by default (`YOKE_ALLOW_STORED_SUBSCRIPTIONS`); operators must check the vendor's terms before turning it on.

## Documentation

- [Architecture overview](docs/architecture/overview.md) and [decision records](docs/architecture/decisions/)
- [Hosting it on one machine](docs/development/hosted.md)
- [Provider onboarding](docs/Provider-Onboarding.md), [harness accounts](docs/product/harness-accounts.md), [git](docs/product/git.md), [skills](docs/product/skills.md), [plugins](docs/product/plugins.md), [API and webhooks](docs/product/api.md)
- [Original brief](docs/Managed-Agents-Architecture.md) and its [diagrams](docs/figjam/), which keep the working title Managed Agents
- [Roadmap](docs/product/roadmap.md) and [tasks](docs/progress/tasks.md)
- [AGENTS.md](AGENTS.md), the engineering contract for people and coding agents
