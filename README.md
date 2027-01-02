<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg">
  <img src="assets/brand/logo.svg" alt="Yoke Plane" width="320">
</picture>

# Yoke Plane

Yoke Plane is a self-hosted control plane for coding-agent sessions, for several organizations. A person opens a session in the web app. It gets an isolated machine of its own, a harness (Claude Code, Codex or Antigravity) runs in it, and the conversation is streamed back. The platform pauses and destroys the machine on its own schedule.

The conversation is kept outside of the machine, so a session goes on after its machine is gone: the next message starts a new one that knows the messages, but not the old files. Harnesses, compute providers and tools (MCP servers) are pluggable, and an organization decides with settings what its sessions may do.

## Demo

https://github.com/user-attachments/assets/c1fc02d4-3fd1-495a-9562-d2c746dd72ee

Two and a half minutes in the running product, with example data and shorter waits. The player starts muted: turn the sound on for the narration. [Watch it in 4K](https://drive.google.com/file/d/1aSdUAMueqlZ10_S493divfHHeSosloN3/view).

## What it does

| | |
| --- | --- |
| **Chat** | Streamed answers, approvals, images, Markdown, choice of model, effort and permission mode, subagents and background commands, one list of sessions ([navigation](docs/product/navigation.md)) |
| **The work of a session** | Files, changes, commits, outputs and running ports in a panel beside the conversation ([session panel](docs/product/session-panel.md), [previews](docs/product/previews.md)) |
| **Repositories** | GitHub and GitLab: several repositories in a session, a branch of its own, commit, push and pull request ([git](docs/product/git.md)) |
| **Access to the machine** | Terminals in tabs, pages of ports, SSH, SFTP and VS Code ([terminals and ports](docs/development/setup.md#terminals-and-ports)), and a desktop with a browser that the person and the agent share ([desktop](docs/development/setup.md#desktop)) |
| **What agents can use** | [Connectors](docs/development/setup.md#connectors) (MCP servers) with rules for each tool, [skills](docs/product/skills.md), [plugins](docs/product/plugins.md), and [connections](docs/product/connections.md) to AWS, Vault and private networks |
| **Accounts and machines** | [Harness accounts](docs/product/harness-accounts.md) with API keys or a person's own subscription, [provider profiles](docs/development/setup.md#provider-profiles), waking, pausing and moving a machine |
| **Organizations** | Roles and invitations, [settings](docs/product/settings-layout.md) with locks and history, quotas, budgets, usage and an audit log |
| **Automation** | API tokens, webhooks, signed events, and an MCP server to manage sessions ([API](docs/product/api.md)) |

## Start

Needs Podman with a Compose provider, on macOS (a running Podman machine) or Linux. Node, a database and cloud accounts are not needed: the default stack runs offline, with a scripted harness and local machines.

```sh
podman compose up -d --build    # start the product at http://127.0.0.1:5173
podman compose down             # stop; keeps the database
```

Sign in as `admin@example.test` with the password `password`. These accounts are for development only. [Development setup](docs/development/setup.md) has the others, the services, real harnesses, database commands and resets.

**To host it** for real providers, put it on one machine with a public address: [the hosted control plane](docs/development/hosted.md).

## Harnesses and providers

What ran with real accounts. A cell says nothing about another one.

| Harness | Daytona | AWS EC2 | Railway |
| --- | --- | --- | --- |
| Claude Code | yes | yes | yes |
| Codex | yes | not verified | yes, a few turns |
| Antigravity | yes | yes, a few turns | not verified |

| | Daytona | AWS EC2 | Railway |
| --- | --- | --- | --- |
| Isolation | microVM | VM | microVM |
| A pause keeps | memory and disk | the disk | no pause: an idle machine is ended |
| Private networks | no | yes | no |

[Current state](docs/progress/current-state.md) says which features ran on which of them, and what was never tried.

Machine charges, API fees and subscriptions are separate. Storing subscription logins is off by default (`YOKE_ALLOW_STORED_SUBSCRIPTIONS`); operators must check the vendor's terms before turning it on.

## Status

In development, with one hosted installation for verification. Not ready for a shared production:

- The hosted stack is one machine without a replica or failover.
- Most features were tried with real models on Daytona only. Costs were never compared with an invoice, because no API key was used.
- Pushes and pull requests at the real GitHub and GitLab, real AWS roles, and sign-in with a real Google account are not verified. Neither are Safari, Firefox and real phones.
- A machine gets a pasted GitHub or GitLab token as it is, and so can use all that the token reaches.

More is under [known limitations](docs/progress/current-state.md#known-limitations).

## Checks

```sh
podman compose run --rm --build gate    # format, lint, types, unit and integration tests, build
scripts/check-affected.sh               # only what a change affects
e2e/run.sh                              # end-to-end scenarios, in a project of their own
scripts/verify.sh                       # a smoke flow in a browser, with pictures
```

GitHub Actions checks every branch that is pushed. A targeted change runs the checks that it **affects**; contracts, domain rules, migrations, dependencies, containers and changes to several areas run the **full** set. `scripts/ci/plan.mjs` decides, and the summary of the run says why. See [testing](docs/development/testing.md#checks-in-github-actions).

Tests against real providers and harnesses cost money and never run there. They need `.env.live` (copy [.env.live.example](.env.live.example); it is gitignored) with an explicit budget: [live tests](docs/development/testing.md#live-tests).

## Documentation

- [Architecture overview](docs/architecture/overview.md), and the [decision records](docs/architecture/decisions/README.md) with the reasons
- [Requirements](docs/product/requirements.md), [roadmap](docs/product/roadmap.md) and [tasks](docs/progress/tasks.md)
- [Setup](docs/development/setup.md), [conventions](docs/development/conventions.md), [testing](docs/development/testing.md), [operations](docs/development/operations.md)
- [Original brief](docs/Managed-Agents-Architecture.md), [provider onboarding](docs/Provider-Onboarding.md) and [diagrams](docs/figjam/) from before development, with the working title Managed Agents. Where they differ from the architecture, the architecture is right

## Contribute

1. Read [AGENTS.md](AGENTS.md), the engineering contract for people and coding agents, and the [conventions](docs/development/conventions.md).
2. Branch from `develop`, the default branch: `feat/…`, `fix/…`, `refactor/…` or `docs/…`.
3. Make one commit for each logical change, with its tests and documents, and a subject such as `fix(api): …`.
4. Run format, lint, types and the tests of what you changed, then push the branch and read its run.

Never commit secrets, real names, addresses or hosts: the repository is public.

Licence: to be decided.
