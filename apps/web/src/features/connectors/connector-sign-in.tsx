import type { ConnectorDetail, ConnectorOAuthStart, ConnectorSignInResult } from '@yoke/contracts';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  RelativeTime,
  Spinner,
  toast,
} from '@yoke/ui';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useRemoveConnectorCredential, useStartConnectorSignIn } from '../../api/queries.ts';
import { describeSignIn, SIGN_IN_PROBLEMS, startProblem } from '../../lib/connector-sign-in.ts';
import { useServices } from '../../services.tsx';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { type Fact, Facts, LastUsed } from '../settings/provider-status.tsx';
import { useOrg } from '../shell/org-context.ts';
import { canSetCredential } from './connector-credential.tsx';
import { credentialTitle, SignInBadge } from './connector-status.tsx';
import { ClientForm } from './oauth-client.tsx';

/** Why a sign-in could not start, in words. */
function StartProblem({ error }: { error: unknown }) {
  const problem = startProblem(error);
  const text = problem && SIGN_IN_PROBLEMS[problem];
  return (
    <Alert variant="destructive" title={text?.title ?? 'The sign-in could not start'}>
      {text?.description ?? errorMessage(error)}
    </Alert>
  );
}

/** What became of a sign-in, shown when the browser comes back from it. */
export function SignInNotice({ result, className }: { result: ConnectorSignInResult; className?: string }) {
  const notice = useRef<HTMLDivElement>(null);
  // The page is new, so nothing would read this out otherwise.
  useEffect(() => {
    notice.current?.focus();
  }, []);
  const problem = describeSignIn(result);
  return (
    <div ref={notice} tabIndex={-1} className={className}>
      {problem === null ? (
        <Alert variant="success" title="You are signed in">
          Your agents can use this connector from their next call on.
        </Alert>
      ) : (
        <Alert variant={result.signIn === 'denied' ? 'warning' : 'destructive'} title={problem.title}>
          {problem.description}
        </Alert>
      )}
    </div>
  );
}

const DESCRIPTIONS: Record<ConnectorDetail['credentialMode'], string> = {
  per_user: 'Calls of your agents use it, so the other system sees them as yours. Nobody else can use it.',
  shared: 'Calls of every member use it. The other system cannot tell the members apart.',
};

function signInFacts({ oauth, credential }: ConnectorDetail): Fact[] {
  return [
    { name: 'Status', value: <SignInBadge status={oauth?.status ?? 'signed_out'} /> },
    ...(oauth?.issuer == null
      ? []
      : [{ name: 'Signed in at', value: <span className="wrap-anywhere">{oauth.issuer}</span> }]),
    ...(credential
      ? [
          {
            name: 'Last renewed',
            value: <RelativeTime value={credential.rotatedAt ?? credential.createdAt} />,
          },
          { name: 'Last used', value: <LastUsed at={credential.lastUsedAt} /> },
        ]
      : []),
  ];
}

/** In place of the credential, for a connector that people sign in to at its own server. */
export function SignInCard({ connector }: { connector: ConnectorDetail }) {
  const { slug } = useOrg();
  const { leaveTo } = useServices();
  const start = useStartConnectorSignIn(slug, connector.id);
  const [signingOut, setSigningOut] = useState(false);
  const { credentialMode, oauth, displayName, status: enabled } = connector;
  const status = oauth?.status ?? 'signed_out';
  const title = credentialTitle(connector);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{title}</CardTitle>
        <CardDescription>{DESCRIPTIONS[credentialMode]}</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4">
        <Facts label={title} facts={signInFacts(connector)} />
        {status === 'signed_in' && (
          <p className="text-sm text-muted-foreground">
            It is renewed when it runs out, as long as the server allows that.
          </p>
        )}
        {status === 'sign_in_again' && (
          <Alert variant="warning" title="A new sign-in is needed">
            The last one ended at the server and could not be renewed. Calls are refused until then.
          </Alert>
        )}
        {start.error !== null && <StartProblem error={start.error} />}
        {canSetCredential(connector) ? (
          <div className="flex flex-wrap gap-2">
            {status !== 'signed_in' && (
              <Button
                size="sm"
                loading={start.isPending}
                disabled={enabled === 'disabled'}
                onClick={() => {
                  void start.run(undefined, {
                    onSuccess: ({ authorizationUrl }) => {
                      leaveTo(authorizationUrl);
                    },
                  });
                }}
              >
                {status === 'signed_out' ? 'Sign in' : 'Sign in again'}
              </Button>
            )}
            {status !== 'signed_out' && (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => {
                  setSigningOut(true);
                }}
              >
                Sign out
              </Button>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Administrators sign in for everybody.</p>
        )}
      </CardContent>
      {signingOut && (
        <SignOutDialog
          connector={connector}
          onClose={() => {
            setSigningOut(false);
          }}
          onDone={() => {
            setSigningOut(false);
            toast({ variant: 'success', title: `Signed out of ${displayName}` });
          }}
        />
      )}
    </Card>
  );
}

function SignOutDialog({
  connector: { id, displayName, credentialMode },
  onClose,
  onDone,
}: {
  connector: ConnectorDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const { slug } = useOrg();
  const remove = useRemoveConnectorCredential(slug, id);
  return (
    <ConfirmDialog
      title={`Sign out of ${displayName}?`}
      action="Sign out"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, { onSuccess: onDone });
      }}
    >
      The sign-in is deleted here, and ended at the server if it offers that.{' '}
      {credentialMode === 'shared'
        ? 'The next call of every session that uses this connector is refused.'
        : 'The next call of your running sessions to this connector is refused.'}
    </ConfirmDialog>
  );
}

const hostOf = (address: string | null) => (address && URL.canParse(address) ? new URL(address).host : null);

/** What the server said when it was asked, before anybody leaves for it. */
function foundFacts({ oauth }: ConnectorDetail, { authorizationUrl }: ConnectorOAuthStart): Fact[] {
  const { host, searchParams } = new URL(authorizationUrl);
  const scopes = searchParams.get('scope');
  return [
    { name: 'You sign in at', value: <span className="wrap-anywhere">{host}</span> },
    {
      name: 'Client',
      value:
        oauth?.client?.source === 'entered'
          ? 'The one that was entered'
          : 'Registered automatically, nothing to enter',
    },
    {
      name: 'Asks for',
      value: scopes ? (
        <code className="font-mono text-xs wrap-anywhere">{scopes}</code>
      ) : (
        'What the server gives without a choice'
      ),
    },
  ];
}

/**
 * The step of the setup in which somebody signs in: the server is asked what it needs, whoever sets the
 * connector up enters a client if it registers nobody, and then the browser leaves for it.
 */
export function SignInStep({ connector, leave }: { connector: ConnectorDetail; leave: ReactNode }) {
  const { slug } = useOrg();
  const { leaveTo } = useServices();
  const start = useStartConnectorSignIn(slug, connector.id);
  const [found, setFound] = useState<ConnectorOAuthStart | null>(null);
  const needsClient = startProblem(start.error) === 'client_required' && connector.manageable;
  const host = hostOf(connector.url) ?? 'the server';

  const ask = (then: (answer: ConnectorOAuthStart) => void = setFound) =>
    void start.run(undefined, { onSuccess: then });

  if (needsClient && !start.isPending) {
    return (
      <>
        <Alert title="The server needs a client ID">
          It does not let this product register itself. Make a client there and enter it here, once for
          everybody who uses the connector.
        </Alert>
        <ClientForm
          connector={connector}
          mustEnter
          submitLabel="Save and check again"
          leave={leave}
          onSaved={() => {
            ask();
          }}
        />
      </>
    );
  }
  return (
    <>
      <p className="text-sm text-muted-foreground">
        People sign in at the server of the connector, not here.
        {!found &&
          ` First, ${host} is asked how that works. This product may register itself there. Nothing about you is sent.`}
      </p>
      {start.isPending && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner label={null} />
          Asking {host}. This can take a moment.
        </p>
      )}
      {start.error !== null && <StartProblem error={start.error} />}
      {found && (
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-border p-4">
          <h3 className="text-sm font-medium">The server supports signing in</h3>
          <Facts label="What the server supports" facts={foundFacts(connector, found)} />
        </div>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {leave}
        {found ? (
          <Button
            loading={start.isPending}
            onClick={() => {
              const leaveWith = ({ authorizationUrl }: ConnectorOAuthStart) => {
                leaveTo(authorizationUrl);
              };
              // The address works for ten minutes. Whoever read for longer gets a new one.
              if (new Date(found.expiresAt).getTime() > Date.now()) leaveWith(found);
              else ask(leaveWith);
            }}
          >
            Sign in
            <ExternalLink aria-hidden />
          </Button>
        ) : (
          <Button
            loading={start.isPending}
            onClick={() => {
              ask();
            }}
          >
            {start.error === null ? 'Check the server' : 'Try again'}
          </Button>
        )}
      </div>
    </>
  );
}
