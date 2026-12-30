import { beforeAll, describe, expect, it } from 'vitest';
import type { MachineShell, Outcome } from './bootstrap.ts';
import { joinPrivateNetworks, type PrivateNetwork } from './private-networks.ts';

// Two containers with a kernel that has WireGuard. See `vpn-server` in compose.yaml.
const { TEST_VPN_SERVER, TEST_VPN_MACHINE } = process.env;

const shellOf = (url = ''): MachineShell & { sh: (command: string) => Promise<string> } => {
  const run = async (script: { command: string; env: Record<string, string> }, timeoutMs: number) => {
    const answer = await fetch(url, { method: 'POST', body: JSON.stringify({ ...script, timeoutMs }) });
    return (await answer.json()) as Outcome;
  };
  return {
    run,
    upload: () => Promise.reject(new Error('not needed')),
    sh: async (command) => {
      const { exitCode, stdout, stderr } = await run({ command, env: {} }, 20_000);
      if (exitCode !== 0) throw new Error(`${command}: ${stderr}`);
      return stdout.trim();
    },
  };
};

describe.skipIf(!TEST_VPN_SERVER || !TEST_VPN_MACHINE)('a machine that joins a private network', () => {
  const server = shellOf(TEST_VPN_SERVER);
  const machine = shellOf(TEST_VPN_MACHINE);
  let network: PrivateNetwork;

  /** Whether the machine gets the page that only the network has. */
  const reaches = async (address = '10.88.1.1'): Promise<boolean> =>
    (await machine.sh(`curl -s -m 3 http://${address}:8088/ || true`)) === 'private';

  beforeAll(async () => {
    const [serverKey = '', machineKey = '', shared = ''] = (
      await server.sh('wg genkey; wg genkey; wg genpsk')
    ).split('\n');
    const publicOf = (key: string) => server.sh(`echo '${key}' | wg pubkey`);
    await server.sh(`
      set -e
      ip link add wg-test type wireguard
      echo '${serverKey}' > /tmp/key && echo '${shared}' > /tmp/shared
      wg set wg-test listen-port 51821 private-key /tmp/key \
        peer '${await publicOf(machineKey)}' preshared-key /tmp/shared allowed-ips 10.88.0.10/32
      ip address add 10.88.0.1/24 dev wg-test
      # Behind the server, on no interface that the machine can see.
      ip address add 10.88.1.1/32 dev lo
      ip link set wg-test up`);
    await server.sh(
      `node -e "require('http').createServer((q, s) => s.end('private')).listen(8088, '10.88.1.1')" >/dev/null 2>&1 &`,
    );
    network = {
      id: 'office',
      privateKey: machineKey,
      address: '10.88.0.10',
      server: {
        publicKey: await publicOf(serverKey),
        presharedKey: shared,
        endpoint: `${await server.sh("hostname -i | cut -d ' ' -f 1")}:51821`,
      },
      routes: ['10.88.1.0/24'],
      dns: { servers: [], domains: [] },
    };
  });

  it('reaches what is in it, only while it is in it', async () => {
    expect(await reaches()).toBe(false);
    expect(await joinPrivateNetworks(machine, [network])).toEqual([{ id: 'office', ok: true }]);
    expect(await reaches()).toBe(true);
    // The same again, as after a change of the settings.
    expect(await joinPrivateNetworks(machine, [network])).toEqual([{ id: 'office', ok: true }]);
    expect(await reaches()).toBe(true);

    expect(await joinPrivateNetworks(machine, [])).toEqual([]);
    expect(await reaches()).toBe(false);
    expect(await machine.sh('ls /sys/class/net')).not.toContain('yoke-vpn');
  });

  it('sends nothing else through it, and lets nobody in from it', async () => {
    const before = await machine.sh('ip route show default');
    await joinPrivateNetworks(machine, [network]);
    expect(await machine.sh('ip route show default')).toBe(before);
    expect(await machine.sh('ip -o route show dev yoke-vpn0')).toBe('10.88.1.0/24 scope link');
    // The machine listens on every address. The server would get an answer without the filter.
    await server.sh('ip route replace 10.88.0.10/32 dev wg-test src 10.88.1.1');
    expect(await server.sh('curl -s -m 3 http://10.88.0.10:8099/ || echo closed')).toBe('closed');
    await joinPrivateNetworks(machine, []);
  });

  it('keeps its keys from whoever uses the machine', async () => {
    await joinPrivateNetworks(machine, [network]);
    const asUser = (command: string) =>
      machine.sh(`setpriv --reuid=1000 --regid=1000 --clear-groups sh -c '${command}' 2>&1 || true`);
    for (const command of ['wg show all private-key', 'wg showconf yoke-vpn0', 'ip link delete yoke-vpn0']) {
      const answer = await asUser(command);
      expect(answer).toMatch(/not permitted|denied/i);
      expect(answer).not.toContain(network.privateKey);
    }
    expect(
      await machine.sh(`grep -rlF '${network.privateKey}' /tmp /run /etc /var 2>/dev/null || true`),
    ).toBe('');
    await joinPrivateNetworks(machine, []);
  });

  it('says why it is not in one, and joins the others all the same', async () => {
    const stranger = await machine.sh('wg genkey');
    const other = { ...network, privateKey: stranger, address: '10.88.0.20' };
    const reports = await joinPrivateNetworks(machine, [
      { ...other, id: 'unknown', routes: ['10.99.0.0/16'] },
      network,
      { ...other, id: 'taken' },
      {
        ...other,
        id: 'names',
        routes: ['10.98.0.0/16'],
        dns: { servers: ['10.98.0.1'], domains: ['a.test'] },
      },
    ]);
    expect(reports).toEqual([
      { id: 'unknown', ok: false, problem: expect.stringContaining('its server did not answer') as string },
      { id: 'office', ok: true },
      { id: 'taken', ok: false, problem: 'something else on the machine uses the route 10.88.1.0/24' },
      { id: 'names', ok: false, problem: expect.stringContaining('systemd-resolved') as string },
    ]);
    expect(JSON.stringify(reports)).not.toContain(stranger);
    expect(await reaches()).toBe(true);
    await joinPrivateNetworks(machine, []);
  }, 60_000);
});
