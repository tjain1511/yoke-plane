import { lookup as resolve } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** A name or a URL leads to an address that this installation does not allow. */
export class AddressNotAllowedError extends Error {
  override readonly name = 'AddressNotAllowedError';
}

/** Everything that is not a public unicast address. */
// Two lists, because Node compares an IPv4 address with the mapped range of IPv6 as well.
const PRIVATE = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  PRIVATE.ipv4.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 96],
  ['::ffff:0:0', 96],
  // Both translate to IPv4 addresses.
  ['64:ff9b::', 96],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  PRIVATE.ipv6.addSubnet(network, prefix, 'ipv6');
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  return PRIVATE[family].check(address, family);
}

/** Names that mean something only inside one machine or network, whatever they resolve to. */
const INSIDE_NAMES = ['localhost', 'local', 'internal', 'home.arpa'];

/**
 * Whether machines elsewhere on the internet could reach the host of this URL, judged by its spelling
 * alone. A single label, such as the name of a Compose service, is known only in its own network.
 */
export function isPublicHost({ hostname }: URL): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host) !== 0) return !isPrivateAddress(host);
  return host.includes('.') && !INSIDE_NAMES.some((name) => host.endsWith(`.${name}`));
}

/** Refuses a URL that is not https or names a private address. Names are checked by `publicLookup`. */
export function checkPublicUrl(url: URL): void {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || (isIP(host) !== 0 && isPrivateAddress(host))) {
    throw new AddressNotAllowedError('address not allowed');
  }
}

/**
 * Resolves names for connections and refuses private addresses. It runs at the moment of connecting,
 * so a name that changes its address after a check does not get past it.
 */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  resolve(hostname, { ...options, all: true }, (error, addresses) => {
    // Without an answer there are no addresses, whatever the types say.
    if (error) {
      callback(error, '');
      return;
    }
    const [first] = addresses;
    if (!first || addresses.some(({ address }) => isPrivateAddress(address))) {
      callback(new AddressNotAllowedError('address not allowed'), '');
    } else if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};
