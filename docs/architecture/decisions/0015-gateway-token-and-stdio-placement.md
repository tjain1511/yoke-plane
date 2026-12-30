# 0015 · Gateway address, per-turn tokens and where stdio connectors run

**Status:** accepted · 2026-12-29 · refines [0012](0012-connector-gateway.md)

**Context.** ADR 0012 fixed one session-scoped gateway for all connectors and left three details open or described them differently from what was built: the shape of the address, the life of the token, and where a stdio connector's process runs. Earlier documents placed stdio connectors inside the session VM. Two of the three harnesses were seen to pass their whole environment to stdio children, and a connector process in the VM would also hold the user's upstream credential next to agent-run code.

**Decision.**

1. **Address.** `/mcp/v1/sessions/<sessionId>?token=<token>`. The harness adapters can hand a CLI only a URL, so the token travels in the query string. The product logs paths only and the runtime redacts the token; a proxy in front of the gateway must not log query strings.
2. **Token.** Minted for each turn, stored hashed, bound to the session, the turn and the machine generation. It stops working when any of those ends or when the session owner loses the right to use connectors.
3. **One harness rule.** The harness is told that everything on the server `yoke` is allowed. The gateway is the only enforcement point for connector tools: it checks the grant, the policy and any lock on every call, raises the approval itself, and checks again after an approval is given. This avoids a double prompt and makes a policy change effective in the middle of a turn.
4. **Events.** The harness reports the call (`tool.requested`, `tool.completed`). The gateway adds only `connector.denied` and the approval events it raises.
5. **stdio connectors run on the gateway**, one process per connector and user, started with a clean environment (PATH, HOME and declared variables only). They never run in the session VM, so an upstream credential never sits beside agent-run code.

**Alternatives.** A token in a header: the CLIs' own configuration formats differ in whether and how headers can be set, which would bring back per-harness code. A token per session: simpler, but a leaked URL would work for the whole session. stdio connectors in the VM: no credential isolation, and the environment leak described above.

**Consequences.**

- stdio connectors execute operator-supplied commands on the gateway host **without a sandbox**. They are off unless `YOKE_ALLOW_STDIO_CONNECTORS` is set (on by default only in development), and only an administrator can register one, as a shared connector. A production deployment that wants them should run the gateway where that is acceptable or wait for a sandboxed runner.
- An approval keeps the tool call's HTTP request open (keepalives every 15 seconds). How long each real CLI waits has not been measured; a CLI with a short tool timeout would fail the call while the approval is still open.
- The gateway needs the database and the secret key, and must be reachable from session machines. A machine at a cloud provider cannot reach a gateway on a laptop (see blocker B8).
