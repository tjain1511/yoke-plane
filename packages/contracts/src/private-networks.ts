import { z } from 'zod';
import { Id, Timestamp } from './common.ts';

/** IPv4 as a number, or null when it is something else. */
export function ipv4Number(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) < 256)) {
    return null;
  }
  return parts.reduce((sum, part) => sum * 256 + Number(part), 0);
}
const ipv4Text = (value: number): string =>
  [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');

interface Range {
  first: number;
  last: number;
}
/** Null when it is no range, or when its address is not the first one of it. */
export function ipv4Range(cidr: string): Range | null {
  const [address = '', bits = '', ...rest] = cidr.split('/');
  const first = ipv4Number(address);
  if (first === null || rest.length > 0 || !/^(?:[0-9]|[12]\d|3[0-2])$/.test(bits)) return null;
  const size = 2 ** (32 - Number(bits));
  return first % size === 0 ? { first, last: first + size - 1 } : null;
}

const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].flatMap(
  (cidr) => ipv4Range(cidr) ?? [],
);
const isPrivate = ({ first, last }: Range): boolean =>
  PRIVATE_RANGES.some((range) => first >= range.first && last <= range.last);
const includes = (cidr: string, address: number): boolean => {
  const range = ipv4Range(cidr);
  return range !== null && address >= range.first && address <= range.last;
};

/** Never the whole internet: a machine sends only what is private through the network. */
const PrivateRoute = z
  .string()
  .trim()
  .refine((cidr) => ipv4Range(cidr) !== null, { error: 'must be a range such as 10.20.0.0/16' })
  .refine((cidr) => isPrivate(ipv4Range(cidr) ?? { first: 0, last: 0 }), {
    error: 'must be a private range: within 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 or 100.64.0.0/10',
  });
const PrivateAddress = z
  .string()
  .trim()
  .refine(
    (text) => {
      const first = ipv4Number(text);
      return first !== null && isPrivate({ first, last: first });
    },
    { error: 'must be a private IPv4 address' },
  );
const HOST = /^(?=.{1,253}$)[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i;
const Domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(HOST, { error: 'must be a domain such as corp.example' });

/** 32 bytes in base64, as `wg` prints keys. */
export const WireGuardKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/, { error: 'must be a key of WireGuard' });

/** Most machines that one network takes at the same time. */
export const MAX_NETWORK_MACHINES = 64;

/** A WireGuard server that machines of sessions join (ADR 0043). */
export const WireGuardConfig = z
  .strictObject({
    kind: z.literal('vpn_wireguard'),
    /** The public address of the server, as `host:port`. */
    endpoint: z
      .string()
      .trim()
      .max(260)
      .refine(
        (text) => {
          const [, host = '', port = ''] = /^(.+):(\d{1,5})$/.exec(text) ?? [];
          return HOST.test(host) && Number(port) > 0 && Number(port) < 65_536;
        },
        { error: 'must be a host and a port such as vpn.example.com:51820' },
      ),
    serverPublicKey: WireGuardKey,
    /** What machines reach through it. Everything else goes the usual way. */
    routes: z.array(PrivateRoute).min(1).max(20),
    /** Each machine has one address, and a key pair that belongs to the address. */
    firstAddress: PrivateAddress,
    machines: z.number().int().min(1).max(MAX_NETWORK_MACHINES).default(10),
    dnsServers: z.array(PrivateAddress).max(3).default([]),
    /** Names below these are looked up at the DNS servers of the network, and no others. */
    dnsDomains: z.array(Domain).max(10).default([]),
  })
  .refine(
    ({ firstAddress, machines }) => {
      const first = ipv4Number(firstAddress);
      return first === null || isPrivate({ first, last: first + machines - 1 });
    },
    { path: ['machines'], error: 'the addresses leave the private range' },
  )
  .refine(({ dnsServers, dnsDomains }) => (dnsServers.length === 0) === (dnsDomains.length === 0), {
    path: ['dnsDomains'],
    error: 'DNS servers and domains are needed together',
  })
  .refine(
    ({ dnsServers, routes }) =>
      dnsServers.every((server) => routes.some((route) => includes(route, ipv4Number(server) ?? -1))),
    { path: ['dnsServers'], error: 'must be in one of the routes' },
  )
  .refine(
    ({ endpoint, routes }) => {
      const address = ipv4Number(endpoint.slice(0, endpoint.lastIndexOf(':')));
      return address === null || !routes.some((route) => includes(route, address));
    },
    { path: ['endpoint'], error: 'cannot be in one of the routes, because the route leads through it' },
  );
export type WireGuardConfig = z.infer<typeof WireGuardConfig>;

/** The addresses that machines get, in order. */
export function machineAddresses({
  firstAddress,
  machines,
}: Pick<WireGuardConfig, 'firstAddress' | 'machines'>): string[] {
  const first = ipv4Number(firstAddress);
  return first === null ? [] : Array.from({ length: machines }, (_, index) => ipv4Text(first + index));
}

/** What the server has to know of each machine. The private keys stay in the secret store. */
export const NetworkPeerList = z.object({
  items: z.array(z.object({ address: z.string(), publicKey: z.string(), inUse: z.boolean() })),
  nextCursor: z.null(),
});
export type NetworkPeerList = z.infer<typeof NetworkPeerList>;

/** `joining` also while it is tried again. */
export const MachineNetworkState = z.enum(['joining', 'connected', 'failed']);
export type MachineNetworkState = z.infer<typeof MachineNetworkState>;

/** A private network of the machine that a session has now. */
export const MachineNetworkView = z.object({
  sourceId: Id,
  name: z.string(),
  state: MachineNetworkState,
  /** Why it could not join, without a full stop. */
  problem: z.string().nullable(),
  /** Turns do not start without it. */
  required: z.boolean(),
  address: z.string().nullable(),
  routes: z.array(z.string()),
  changedAt: Timestamp,
});
export type MachineNetworkView = z.infer<typeof MachineNetworkView>;
export const MachineNetworkList = z.object({
  items: z.array(MachineNetworkView),
  nextCursor: z.null(),
});
export type MachineNetworkList = z.infer<typeof MachineNetworkList>;
