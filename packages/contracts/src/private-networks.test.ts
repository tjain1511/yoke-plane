import { describe, expect, it } from 'vitest';
import { machineAddresses, WireGuardConfig } from './private-networks.ts';

const BASE = {
  kind: 'vpn_wireguard',
  endpoint: 'vpn.example.test:51820',
  serverPublicKey: 'c2VydmVyLXB1YmxpYy1rZXktZm9yLWEtdGVzdC0wMDA=',
  routes: ['10.20.0.0/16'],
  firstAddress: '10.70.0.254',
};
const problemAt = (change: object) =>
  WireGuardConfig.safeParse({ ...BASE, ...change }).error?.issues[0]?.path[0];

describe('a private network', () => {
  it('has an address for each machine', () => {
    const config = WireGuardConfig.parse({ ...BASE, machines: 3 });
    expect(machineAddresses(config)).toEqual(['10.70.0.254', '10.70.0.255', '10.70.1.0']);
  });

  it('leads only to private ranges', () => {
    for (const route of [
      '0.0.0.0/0',
      '10.0.0.0/7',
      '8.8.8.0/24',
      '169.254.0.0/16',
      '127.0.0.0/8',
      '::/0',
      '10.20.0.1/16',
      '10.20.0.0',
    ]) {
      expect(problemAt({ routes: ['10.20.0.0/16', route] }), route).toBe('routes');
    }
    for (const route of ['10.0.0.0/8', '172.16.0.0/12', '192.168.4.0/24', '100.64.0.0/10', '10.1.2.3/32']) {
      expect(problemAt({ routes: [route] }), route).toBeUndefined();
    }
  });

  it('does not lead to its own server, and has its DNS servers inside', () => {
    expect(problemAt({ endpoint: '10.20.3.4:51820' })).toBe('endpoint');
    expect(problemAt({ endpoint: '10.21.3.4:51820' })).toBeUndefined();
    expect(problemAt({ endpoint: 'vpn.example.test' })).toBe('endpoint');
    expect(problemAt({ endpoint: "x'; reboot:1" })).toBe('endpoint');
    expect(problemAt({ dnsServers: ['10.21.0.2'], dnsDomains: ['corp.example'] })).toBe('dnsServers');
    expect(problemAt({ dnsServers: ['10.20.0.2'] })).toBe('dnsDomains');
    expect(problemAt({ dnsServers: ['10.20.0.2'], dnsDomains: ['corp.example'] })).toBeUndefined();
    expect(problemAt({ dnsServers: ['10.20.0.2'], dnsDomains: ['~.'] })).toBe('dnsDomains');
  });

  it('stays within the private range with all of its machines', () => {
    expect(problemAt({ firstAddress: '10.255.255.250', machines: 7 })).toBe('machines');
    expect(problemAt({ firstAddress: '203.0.113.4' })).toBe('firstAddress');
    expect(problemAt({ machines: 65 })).toBe('machines');
    expect(problemAt({ serverPublicKey: 'short' })).toBe('serverPublicKey');
  });
});
