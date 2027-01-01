# 0043 · Private networks: machines borrow an address of a WireGuard server

**Status:** accepted · 2026-12-30 · extends [0042](0042-connections.md)

**Context.** Sessions need databases, registries and internal sites that no public address leads to. People already run VPN servers for that. An admin wants to set one up once; whoever runs a session should paste nothing, and an agent must not come into the possession of a key that opens the network from anywhere else.

**Decision.**

1. **A private network is a connection** of the kind `vpn_wireguard`: the same scopes, bindings, settings, audit and page. What a session gets is not a value but the delivery `private_network`: its machine joins.
2. **The server knows a fixed set of machines.** The connection names a first address and how many machines there are (64 at most). The installation makes a key pair for each address (`network_peers`), shows the public keys as a block for the configuration of the server, and keeps the private ones in the secret store. Nobody has to run anything on the server that this platform could call, and nothing has to be registered while a session starts.
3. **A machine borrows an address while it is awake.** The database lends one to a machine, and it is free again as soon as that machine sleeps or is gone. That follows from the state of the machine, so a crash cannot lose an address. When all are in use, the machine starts without the network and says so.
4. **Only private ranges go through it.** Routes must lie in 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 or 100.64.0.0/10, so a default route cannot be entered. DNS servers of the network answer only for the domains that are named.
5. **The worker joins, before the runtime starts and after every wake,** as root through the shell that installs the runtime. The agent runs as another user, who can neither read the key nor change the network. Nothing is written to the disk. A filter on the machine lets only answers in, so nobody in the network, another session included, can open a connection to it.
6. **"Connected" means that the server answered.** A machine that gets no handshake within 15 seconds leaves again and records why. The session goes on without the network, unless its binding says `required`: then the api holds a turn back until the machine has joined, and fails it with the reason if it could not. Every such turn also makes the machine try again. Since the amendment of [0042](0042-connections.md), every turn tries a failed network again, the conversation and the agent are told when it is missing, and the connection itself can be marked as needed.
7. **The check speaks WireGuard.** The api sends the first message of the protocol with a key that no machine uses, and opens no tunnel. A server answers only a key that it knows, so this tells whether the machines were added.
8. **Each provider says whether its machines can** (`capabilities.privateNetworks`):

| Provider | Machines can join | Why |
|---|---|---|
| AWS EC2 | yes | A virtual machine with a kernel of its own, and root for the worker. |
| Daytona, Railway | no, not tried | It is not known whether their sandboxes allow a network interface of one's own. |
| Local | no | A process on the computer of the developer, who would have to give it root. |

**Alternatives.** _A mesh VPN with an auth key_ (another vendor's client on every machine) registers machines by itself and could become a second kind; it needs an account, and its keys open more than one machine at a time. _A proxy in user space,_ for machines without root: programs have to know about it, and most database clients do not. It can follow for providers that turn out to need it. _One key for all machines:_ a WireGuard server sends to the last one that spoke, so two machines would take each other's answers. _Registering keys at the server when a session starts:_ needs an API there, which plain WireGuard does not have.

**Consequences.**

- The number of machines that can be in a network at the same time is fixed in its settings. Raising it means adding keys to the server.
- A key is used again by the next machine that borrows its address. The keys never leave the root of a machine.
- Only IPv4 so far.
- The first start installs WireGuard from the distribution, which takes some seconds. An image that has `wireguard-tools` and `nftables` avoids it.
- If the server goes away later, the state of the machine stays "connected" until it joins again.
