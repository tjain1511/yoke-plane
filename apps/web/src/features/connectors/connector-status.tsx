import type { ConnectorSignInStatus, ConnectorView } from '@yoke/contracts';
import { Alert, Badge, type BadgeProps, type Fact, LoadingLine } from '@yoke/ui';
import { Fingerprint, LastUsed } from '../settings/provider-status.tsx';
import { AUTH_NAMES, harnessNames, TRANSPORT_NAMES } from './connectors.ts';

/** Whose credential the calls of the person use. */
export const credentialTitle = ({ credentialMode, auth }: Pick<ConnectorView, 'credentialMode' | 'auth'>) =>
  auth === 'oauth'
    ? credentialMode === 'shared'
      ? 'Sign-in of the organization'
      : 'Your sign-in'
    : credentialMode === 'shared'
      ? 'Credential of the organization'
      : 'Your credential';

const SIGN_IN_STATES: Record<ConnectorSignInStatus, { label: string; variant: BadgeProps['variant'] }> = {
  signed_in: { label: 'Signed in', variant: 'success' },
  signed_out: { label: 'Not signed in', variant: 'warning' },
  sign_in_again: { label: 'Sign-in ended', variant: 'warning' },
};

export function SignInBadge({ status }: { status: ConnectorSignInStatus }) {
  const { label, variant } = SIGN_IN_STATES[status];
  return <Badge variant={variant}>{label}</Badge>;
}

/** Only when the calls of the person would fail without doing something about it. */
export function CredentialBadge({
  connector: { auth, credential, oauth, harnesses, needsCredential },
}: {
  connector: ConnectorView;
}) {
  if (harnesses) {
    const hasEnded = harnesses.some(({ status }) => status === 'sign_in_again');
    return needsCredential ? <SignInBadge status={hasEnded ? 'sign_in_again' : 'signed_out'} /> : null;
  }
  if (auth === 'oauth') {
    const status = oauth?.status ?? 'signed_out';
    return status === 'signed_in' ? null : <SignInBadge status={status} />;
  }
  return auth !== 'none' && !credential ? <Badge variant="warning">Credential missing</Badge> : null;
}

/** Whether there is one and which, without showing it. */
export function credentialFacts(connector: ConnectorView): Fact[] {
  const { auth, credential } = connector;
  const name = credentialTitle(connector);
  if (auth === 'none') return [{ name, value: 'Not needed' }];
  if (auth === 'oauth') {
    const status = connector.oauth?.status ?? 'signed_out';
    return [
      { name, value: <SignInBadge status={status} /> },
      ...(credential ? [{ name: 'Last used', value: <LastUsed at={credential.lastUsedAt} /> }] : []),
    ];
  }
  if (!credential) return [{ name, value: <Badge variant="warning">Missing</Badge> }];
  return [
    {
      name,
      value: (
        <>
          Set, <Fingerprint credential={credential} />
        </>
      ),
    },
    { name: 'Last used', value: <LastUsed at={credential.lastUsedAt} /> },
  ];
}

export const connectionFacts = ({ transport, auth, harnesses }: ConnectorView): Fact[] => [
  { name: 'Transport', value: TRANSPORT_NAMES[transport] },
  ...(harnesses ? [{ name: 'Connects from', value: `The harness: ${harnessNames(harnesses)}` }] : []),
  { name: 'Signs in with', value: AUTH_NAMES[auth] },
];

export const toolCount = (count: number) => `${String(count)} ${count === 1 ? 'tool' : 'tools'}`;

export const hasToolChanges = ({ changes }: ConnectorView['discovery']): boolean =>
  changes !== null && changes.added.length + changes.removed.length + changes.changed.length > 0;

/** In the words of the gateway or the connector. */
export function DiscoveryProblem({ problem }: { problem: string }) {
  return (
    <Alert variant="destructive" title="The tools could not be listed">
      <span className="wrap-anywhere">{problem}</span>
    </Alert>
  );
}

export const Asking = ({ name }: { name: string }) => (
  <LoadingLine>{`Asking ${name} for its tools. This can take a moment.`}</LoadingLine>
);
