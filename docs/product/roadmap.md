# Roadmap

What each milestone is for and how far it is. Tasks with their evidence are in [../progress/tasks.md](../progress/tasks.md), what exists and where it ran in [../progress/current-state.md](../progress/current-state.md).

**Built** means merged, with its checks. It does not mean tried with every harness and provider: the third column says what is missing.

| Milestone | State | Still open |
| --- | --- | --- |
| M0 Foundations | Done | |
| M1 Vertical slice, offline | Done | |
| M2 First real harness and provider | Done | A control plane on a laptop cannot be reached from cloud machines (M2-07) |
| M3 Connectors | Built | OAuth with a real provider; a connector that asks, with a real harness (M3-07) |
| M4 The matrix | Built | Codex on EC2 and Antigravity on Railway have never run |
| M5 Settings and governance | Done | |
| M6 API, webhooks and automation | Built | Real errors of vendors for pools of accounts (M6-03) |
| M7 Remote access and rollout gates | Done | The gates ran with the local provider and the scripted harness only |
| M8 Hosted control plane on one machine | Done | |
| M9 Models, modes, limits, cost, moving and waking | Built | Budgets and pools with real API keys; waking on every provider |
| M10 Repositories and pull requests | Built | A push and a pull request at a real host; a GitHub App; GitLab |
| M11 Chat: images, phones, background work | Built | Images that the agent makes, other files with a message, generating images (M11-06 to M11-08) |
| M12 Brand, navigation, settings, motion, CI | Built | Real phones, Safari and Firefox |
| M13 Several repositories in a session | Built | Pasted GitHub tokens limited to the chosen repositories (M13-10) |
| M14 Workspace: files, changes, artifacts, one panel | Built | The panel in its present form on an installation |
| M15 Terminals, ports, SSH and editors | Built | VS Code on a person's own computer |
| M16 Desktop and shared browser | Built | Real phones; Codex on EC2 and Antigravity on Railway |
| M17 Skills | Built | EC2 and Railway |
| M18 Connections: AWS, Vault, private networks | Built | Real AWS roles and the Identity Center |
| M19 Harness versions and provider profiles | Built | |
| M20 Plugins | Built | Hooks around calls and subagents of a plugin with real models |
| M21 Previews, and artifacts of vendors | Built | Artifacts of claude.ai wait for a decision of the owner (M21-02) |

## Next

1. Use what is built with the real services that the table names.
2. The open tasks: M13-10 first, because it limits what a pasted token can reach, then M11-06, M11-07, M11-08 and M6-03.

## Not planned

- Private networks for machines of Daytona and Railway, until it is known what their sandboxes allow ([B5](../progress/blockers.md)). Machines of AWS EC2 have them (M18-04).
- A shared production deployment with replicas, a managed database and a key service. [Infrastructure](../architecture/infrastructure.md#production-topology-target) describes the target.
