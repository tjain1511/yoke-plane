import type { MachineShell } from './bootstrap.ts';
import { execute } from './bootstrap.ts';

/** A WireGuard network, with what one machine needs to be in it. Holds secrets: never log it. */
export interface PrivateNetwork {
  /** Names it in the answer. */
  id: string;
  privateKey: string;
  /** The address of the machine in the network. */
  address: string;
  server: { publicKey: string; presharedKey?: string | undefined; endpoint: string };
  /** What goes through the network. Everything else is left as it is. */
  routes: readonly string[];
  dns: { servers: readonly string[]; domains: readonly string[] };
}

/** `problem` is for users, without its full stop, and holds nothing secret. */
export type NetworkReport = { id: string; ok: true } | { id: string; ok: false; problem: string };

/** Installing takes most of it, and only the first time. */
const JOIN_TIMEOUT_MS = 150_000;

/**
 * Runs as root. Whoever uses the machine is another user, and can neither read the keys nor change the
 * networks. Nothing is written to the disk, so a machine that sleeps has left.
 *
 * Nobody in the network can open a connection to the machine: only answers come in.
 */
const JOIN = `
set -u
umask 077
mkdir -p /run/lock
exec 9>/run/lock/yoke-networks
flock 9
fail() { echo "network $1 failed $2"; }

for path in /sys/class/net/yoke-vpn*; do
  if [ -e "$path" ]; then ip link delete dev "\${path##*/}"; fi
done
if [ "$COUNT" = 0 ]; then exit 0; fi

if ! command -v wg >/dev/null || ! command -v nft >/dev/null; then
  if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    { timeout 40 apt-get update && timeout 70 apt-get -o DPkg::Lock::Timeout=30 install -y --no-install-recommends wireguard-tools nftables; } >/dev/null 2>&1
  elif command -v dnf >/dev/null; then timeout 110 dnf install -y wireguard-tools nftables >/dev/null 2>&1
  elif command -v apk >/dev/null; then timeout 110 apk add --no-cache wireguard-tools-wg nftables >/dev/null 2>&1
  fi
fi

filter() {
  nft -f - 2>/dev/null <<'RULES'
table inet yoke_vpn
delete table inet yoke_vpn
table inet yoke_vpn {
  chain input {
    type filter hook input priority 0; policy accept;
    iifname "yoke-vpn*" ct state established,related accept
    iifname "yoke-vpn*" drop
  }
  chain forward {
    type filter hook forward priority 0; policy accept;
    iifname "yoke-vpn*" drop
  }
}
RULES
}
problem=
if ! command -v wg >/dev/null || ! command -v nft >/dev/null; then problem='WireGuard could not be installed on the machine'
elif ! filter; then problem='the machine could not be closed to connections from it'
fi

# The name servers that the machine uses already stay where they are, also when a route covers them.
gateway=$(ip -4 route show default | sed -n 's/^default via \\([0-9.]*\\) dev \\([^ ]*\\).*/via \\1 dev \\2/p' | head -n 1)
keep_name_servers() {
  if [ -z "$gateway" ]; then return 0; fi
  for server in $(sed -n 's/^nameserver \\([0-9.]*\\)$/\\1/p' /run/systemd/resolve/resolv.conf /etc/resolv.conf 2>/dev/null); do
    case $server in 127.*) continue ;; esac
    if ip -4 route get "$server" 2>/dev/null | grep -q ' via '; then
      ip route replace "$server/32" $gateway 2>/dev/null
    fi
  done
}

join() {
  name=yoke-vpn$1 config=$2 address=$3 routes=$4 servers=$5 domains=$6
  ip link add dev "$name" type wireguard 2>/dev/null || { reason='this machine has no WireGuard'; return 1; }
  # What wg says could repeat a key.
  printf '%s\\n' "$config" | WG_ENDPOINT_RESOLUTION_RETRIES=2 timeout 15 wg setconf "$name" /dev/stdin 2>/dev/null ||
    { reason='the machine does not accept its settings, or the name of its server does not exist'; return 1; }
  ip address add "$address/32" dev "$name" && ip link set "$name" mtu 1420 up ||
    { reason='the machine cannot use its address'; return 1; }
  for route in $routes; do
    ip route add "$route" dev "$name" 2>/dev/null || { reason="something else on the machine uses the route $route"; return 1; }
  done
  if [ -n "$servers" ]; then
    command -v resolvectl >/dev/null && resolvectl dns "$name" $servers 2>/dev/null &&
      resolvectl domain "$name" $domains 2>/dev/null && resolvectl default-route "$name" no 2>/dev/null ||
      { reason='the machine cannot look up names in it, because it has no systemd-resolved'; return 1; }
  fi
}

joined=
index=0
while [ "$index" -lt "$COUNT" ]; do
  if [ -n "$problem" ]; then fail "$index" "$problem"
  else
    if [ "$index" = 0 ]; then keep_name_servers; fi
    eval "set -- \\"\\$CONFIG_$index\\" \\"\\$ADDRESS_$index\\" \\"\\$ROUTES_$index\\" \\"\\$SERVERS_$index\\" \\"\\$DOMAINS_$index\\""
    if join "$index" "$@"; then joined="$joined $index"
    else
      ip link delete dev "yoke-vpn$index" 2>/dev/null
      fail "$index" "$reason"
    fi
  fi
  index=$((index + 1))
done

# The server answers only a machine that it knows.
tries=0
while [ -n "$joined" ] && [ "$tries" -lt 30 ]; do
  waiting=
  for index in $joined; do
    if [ "$(wg show "yoke-vpn$index" latest-handshakes | cut -f 2)" -gt 0 ] 2>/dev/null; then echo "network $index ok"
    else waiting="$waiting $index"
    fi
  done
  joined=$waiting
  tries=$((tries + 1))
  if [ -n "$joined" ]; then sleep 0.5; fi
done
for index in $joined; do
  ip link delete dev "yoke-vpn$index"
  fail "$index" 'its server did not answer. It has to know the machines and to let UDP through'
done
exit 0
`;

/** What `wg setconf` reads. The machine speaks first and keeps speaking, so no server has to find it. */
const configOf = ({ privateKey, server, routes }: PrivateNetwork): string =>
  [
    '[Interface]',
    `PrivateKey = ${privateKey}`,
    '[Peer]',
    `PublicKey = ${server.publicKey}`,
    ...(server.presharedKey === undefined ? [] : [`PresharedKey = ${server.presharedKey}`]),
    `Endpoint = ${server.endpoint}`,
    `AllowedIPs = ${routes.join(', ')}`,
    'PersistentKeepalive = 25',
  ].join('\n');

/**
 * Puts a machine in exactly these networks: it leaves the others, and joins anew those that it is in. A
 * network that fails does not keep it out of the others.
 */
export async function joinPrivateNetworks(
  shell: MachineShell,
  networks: readonly PrivateNetwork[],
): Promise<NetworkReport[]> {
  const env: Record<string, string> = { COUNT: String(networks.length) };
  for (const [index, network] of networks.entries()) {
    const at = String(index);
    env[`CONFIG_${at}`] = configOf(network);
    env[`ADDRESS_${at}`] = network.address;
    env[`ROUTES_${at}`] = network.routes.join(' ');
    env[`SERVERS_${at}`] = network.dns.servers.join(' ');
    env[`DOMAINS_${at}`] = network.dns.domains.map((domain) => `~${domain}`).join(' ');
  }
  const output = await execute(shell, { command: JOIN, env }, JOIN_TIMEOUT_MS);
  return networks.map(({ id }, index) => {
    const [, state, problem] =
      new RegExp(`^network ${String(index)} (ok|failed)(?: (.*))?$`, 'm').exec(output) ?? [];
    if (state === 'ok') return { id, ok: true };
    return { id, ok: false, problem: problem ?? 'the machine did not say whether it worked' };
  });
}
