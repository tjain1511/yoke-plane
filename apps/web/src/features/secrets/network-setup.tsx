import type { NetworkPeerList, SecretSourceView } from '@yoke/contracts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CodeBlock } from '@yoke/ui';
import { useNetworkPeers } from '../../api/secrets-queries.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';

/** What the server has to know, in the form of its configuration file. */
export const peerBlocks = (peers: NetworkPeerList['items'], presharedKey: boolean): string =>
  peers
    .map(({ address, publicKey }) =>
      [
        '[Peer]',
        `PublicKey = ${publicKey}`,
        ...(presharedKey ? ['PresharedKey = <the preshared key of this connection>'] : []),
        `AllowedIPs = ${address}/32`,
      ].join('\n'),
    )
    .join('\n\n');

/** What an admin of the network does once, so that its server lets the machines in. */
export function NetworkSetup({ source }: { source: SecretSourceView }) {
  const { slug } = useOrg();
  const peers = useNetworkPeers(slug, source.id, source.version);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Let the machines in at the server</CardTitle>
        <CardDescription>
          Add this to the configuration of the server once, reload it, then check the connection. Nothing here
          is a secret: the private keys stay in this installation and are given to one machine at a time.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-3">
        <Loaded query={peers} failure="The keys of the machines could not be loaded" headingAs="h3">
          {({ items }) => (
            <>
              <CodeBlock
                title="Machines, for example in /etc/wireguard/wg0.conf"
                code={peerBlocks(items, source.credential !== null)}
                wrap
              />
              <p className="text-xs text-muted-foreground">
                {String(items.filter(({ inUse }) => inUse).length)} of {String(items.length)} addresses are in
                use. A machine has one while it is awake.
              </p>
            </>
          )}
        </Loaded>
      </CardContent>
    </Card>
  );
}
