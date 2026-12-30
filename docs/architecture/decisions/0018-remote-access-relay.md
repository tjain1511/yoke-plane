# 0018 · Terminals and ports are relayed by the api

**Status:** accepted · 2026-12-29 · builds on [0005](0005-in-vm-runtime-dials-out.md), [0006](0006-controller-owns-clocks.md) · extended for terminals by [0030](0030-typing-into-a-terminal-far-away.md)

**Context.** People need a shell on the machine of their session and a way to its ports. Both were first opened at the provider: an SSH tunnel on Daytona outlived the grant it was opened with, and one on EC2 survived the removal of its firewall rule. A passive SSH session also kept a sandbox awake. Whoever hands out provider access cannot take it back in time. Machines also have no inbound route (0005), and should not get one.

**Decision.**

1. **A grant first.** `POST …/sessions/:id/access` checks permission, ownership, settings and the machine, writes a row in `access_grants`, and answers with a ticket for one WebSocket: single use, 30 seconds, only its hash stored. The browser's socket needs the ticket, the cookie of the same sign-in, and the web app's `Origin`. API tokens cannot open access.
2. **Two sockets meet in one api process.** The api that gets the browser's socket asks the machine through the database and `NOTIFY`, so any replica may hold the control channel. The runtime gets `access.open` with a single-use token, and dials out to `/runtime/v1/access/:grantId`. Binary frames are data, text frames are control. The control channel carries no bulk data.
3. **The api cuts.** Whatever ends a grant sends `NOTIFY access_changes` in the transaction that made the change: the grant, session, machine, sign-in, membership or settings. The api that holds the sockets checks the grant again and closes both. A check every three seconds is the backstop, and when it cannot reach the database for five of them, access ends too.
4. **Backpressure, not buffers.** The api stops reading one side while more than 1 MiB waits for the other.
5. **The terminal is `script` with `stty`**, both started by the runtime: a login shell on a pseudo-terminal, in the workspace, with an environment written from scratch. When it closes, everything in the terminal's process session gets `SIGHUP` and, 300 ms later, `SIGKILL`. The runtime tries it once at the start and says in `hello` what it can offer, so a machine without the two programs offers ports only.
6. **Ports are `127.0.0.1` in the machine only.** One grant is one TCP connection. The port comes from the grant, checked against `access.allowedPorts`.
7. **An open socket is no activity.** Input in a terminal moves the idle deadline when `access.terminalInputIsActivity` says so (default). Answers that the terminal program gives by itself do not count. The lifetime deadline never moves.
8. **The audit log has who, when, why it ended and how many bytes.** No content is stored or logged anywhere. The browser hears of the end of a terminal, desktop or forwarded port after its entry is written, or after three seconds. Nothing passes meanwhile, and the machine's side is cut at once (2026-12-31; before, the entry could be missing for whoever looked at once).

**Alternatives.** _Provider SSH, exec or signed URLs:_ cannot be cut reliably, and differ for each provider. _A separate access service:_ better isolation of bulk traffic from the API and the likely next step under load, but it needs the same checks and one more thing to run. _Data over the control channel:_ one busy terminal would delay events and approvals. _Sticky routing without a dial address:_ the runtime and the browser arrive from different places, so a load balancer cannot match them without knowing the grant.

For the pseudo-terminal: _`node-pty`_ is a native module. The runtime reaches machines as one bundled file, `node-pty` has no prebuilt Linux binaries, and would have to be compiled on, or for, each image and architecture. _`python3 -c 'import pty'`_ works where Python is, and the slim Node images have none. `script` comes with util-linux on Debian and Ubuntu, and on Alpine as `util-linux-misc`.

**Consequences and limits.**

- **Replicas.** Both sockets must reach the same api process. With more than one api, each needs an address of its own that machines can reach, in `YOKE_API_INSTANCE_URL`, or routing that does the same. Without it the machine's socket may arrive at the wrong one. It is refused there, and the grant ends as `machine_unreachable`.
- When an api process dies, its connections die with it. Its grants look open until they expire and a sweep ends them. One that was revoked in the instant before has `access.revoked` in the audit log, and no `access.ended`.
- **The shell is the agent's user.** Its environment holds no secrets, but a person there can read what the agent can: during a turn also the environment of the harness and the file with the gateway's token. So only the owner of a session may open access, unless `access.adminsMayOpen` is on, and who opened it is audited.
- The runtime's own start-up environment stays readable to that user in `/proc`, and holds the bootstrap token. That token is bound to one machine and one session and stops working once the runtime has reconnected with a successor or it expires; until then the person, like the agent, could speak as the runtime of their own session, and of no other. Running the runtime as a different user from the agent and the shell would close this, and is not built.
- A process that starts a process session of its own (`setsid`, `nohup` alone does not) outlives the terminal, as any background work of the agent does. It ends with the machine. It has no way to the browser.
- After a cut, what the api already handed to the operating system can still arrive at the browser. Nothing more is read from the machine.
- A provider that pauses a machine freezes its processes. The sockets are cut before; the shell is killed when the machine runs again.
- A side that takes no data for a minute counts as gone. A TCP connection cannot be closed in one direction only.
- The ticket is part of an address and can appear in the log of a proxy. It is used by then, and useless without the cookie.
- The ports are open by default, since a terminal reaches them anyway.
- Tested with the local provider only. Whether the images of Daytona, EC2 and Railway have what the terminal needs was not checked there (B8).
