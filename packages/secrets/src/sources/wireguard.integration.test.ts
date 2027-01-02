import { beforeAll, describe, expect, it } from 'vitest';
import { createWireGuardKeyPair, greetWireGuardServer } from './wireguard.ts';

// The WireGuard of a kernel. See `vpn-server` in compose.yaml.
const { TEST_VPN_SERVER } = process.env;

async function server(command: string): Promise<string> {
  const body = JSON.stringify({ command, env: {}, timeoutMs: 20_000 });
  const answer = await fetch(TEST_VPN_SERVER ?? '', { method: 'POST', body });
  const { exitCode, stdout, stderr } = (await answer.json()) as Record<string, string | number>;
  if (exitCode !== 0) throw new Error(`${command}: ${String(stderr)}`);
  return String(stdout).trim();
}

describe.skipIf(!TEST_VPN_SERVER)('a greeting to a WireGuard server', () => {
  const own = createWireGuardKeyPair();
  const machine = createWireGuardKeyPair();
  const shared = createWireGuardKeyPair().privateKey;
  const sharing = createWireGuardKeyPair();
  let endpoint: string;
  const deps = { allowPrivate: true, now: () => new Date() };
  const greet = (keys: { privateKey: string; presharedKey?: string }, serverPublicKey = own.publicKey) =>
    greetWireGuardServer({ endpoint, serverPublicKey }, keys, deps);

  beforeAll(async () => {
    await server(`
      # From a run before, when the server was kept.
      ip link delete wg-greet 2>/dev/null
      set -e
      ip link add wg-greet type wireguard
      echo '${own.privateKey}' > /tmp/greet-key && echo '${shared}' > /tmp/greet-shared
      wg set wg-greet listen-port 51822 private-key /tmp/greet-key \
        peer '${machine.publicKey}' allowed-ips 10.89.0.10/32 \
        peer '${sharing.publicKey}' preshared-key /tmp/greet-shared allowed-ips 10.89.0.11/32
      ip link set wg-greet up`);
    endpoint = `${await server("hostname -i | cut -d ' ' -f 1")}:51822`;
  });

  it('is answered when the server knows the machine', async () => {
    expect(await server(`echo '${machine.privateKey}' | wg pubkey`)).toBe(machine.publicKey);
    await greet(machine);
    await greet({ ...sharing, presharedKey: shared });
  });

  it('tells a wrong preshared key from silence', async () => {
    await expect(greet(sharing)).rejects.toThrow('another preshared key');
    await expect(greet(createWireGuardKeyPair())).rejects.toThrow('did not answer');
    await expect(greet(machine, createWireGuardKeyPair().publicKey)).rejects.toThrow('did not answer');
  });

  it('goes to no private address unless the installation allows it', async () => {
    const refused = greetWireGuardServer({ endpoint, serverPublicKey: own.publicKey }, machine, {
      ...deps,
      allowPrivate: false,
    });
    await expect(refused).rejects.toThrow('does not allow the address');
  });
});
