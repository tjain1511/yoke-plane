import { type GitAccountView, type GitConnectResult, type GitHostView, isAtGitHost } from '@yoke/contracts';
import { useSearch } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  LoadingLine,
  PageHeader,
  RelativeTime,
  SecretInput,
  toast,
} from '@yoke/ui';
import { ExternalLink, FolderGit2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import {
  useCheckGitAccount,
  useConnectGitToken,
  useGitAccounts,
  useGitHosts,
  useRemoveGitAccount,
  useStartGitConnect,
} from '../../api/git-queries.ts';
import { formatDateTime } from '../../lib/format.ts';
import { connectResult, describeConnect, gitProblem, permissionList } from '../../lib/git-connect.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useServices } from '../../services.tsx';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { type Fact, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { ConnectedPeople, GitAppCard } from './git-admin.tsx';
import { counted, TOKEN_STEPS } from './repositories.ts';

export function GitPage() {
  useDocumentTitle('Git accounts');
  const { slug, access } = useOrg();
  const result = connectResult(useSearch({ from: '/o/$orgSlug/settings/git' }));
  const hosts = useGitHosts(slug, { enabled: access.useGitAccounts });
  if (!access.useGitAccounts) return <NoPermission need="the member role to use git accounts" />;
  return (
    <>
      <PageHeader
        title="Git accounts"
        description="With an account at a git host, sessions can work in your repositories: they are cloned into the machine, and the agent can fetch and push."
      />
      <div className="grid grid-cols-1 gap-6">
        {result && <ConnectNotice result={result} />}
        <Loaded query={hosts} failure="The git accounts could not be loaded">
          {({ items }) => (
            <>
              {items.map((host) =>
                host.enabled ? (
                  <HostCard key={host.host} host={host} />
                ) : (
                  <EmptyState
                    key={host.host}
                    headingAs="h2"
                    icon={FolderGit2}
                    title={`${host.name} is turned off`}
                    description="The rules of the organization do not allow repositories from there."
                  />
                ),
              )}
              {access.manageGitApp &&
                items
                  .filter(({ appSupported }) => appSupported)
                  .map(({ host, name }) => <GitAppCard key={host} host={host} name={name} />)}
              {access.readAllGitAccounts && <ConnectedPeople />}
            </>
          )}
        </Loaded>
      </div>
    </>
  );
}

/** What became of connecting, shown when the browser comes back from the host. */
function ConnectNotice({ result }: { result: GitConnectResult }) {
  const notice = useRef<HTMLDivElement>(null);
  // The page is new, so nothing would read this out otherwise.
  useEffect(() => {
    notice.current?.focus();
  }, []);
  const problem = describeConnect(result);
  return (
    <div ref={notice} tabIndex={-1}>
      {problem === null ? (
        <Alert variant="success" title="Your git account is connected">
          You can now choose a repository when you start a session.
        </Alert>
      ) : (
        <Alert variant={result.connect === 'denied' ? 'warning' : 'destructive'} title={problem.title}>
          {problem.description}
        </Alert>
      )}
    </div>
  );
}

function HostCard({ host }: { host: GitHostView }) {
  const { slug } = useOrg();
  const accounts = useGitAccounts(slug);
  const { leaveTo } = useServices();
  const start = useStartGitConnect(slug);
  const [pasting, setPasting] = useState(false);
  // Its permissions are looked at right away, before a session finds out.
  const [added, setAdded] = useState<string | null>(null);
  const [removing, setRemoving] = useState<GitAccountView | null>(null);
  const { appSupported, appAvailable, personalTokensAllowed, installUrl, name } = host;
  const connect = () => {
    void start.run(host.host, {
      onSuccess: ({ authorizationUrl }) => {
        leaveTo(authorizationUrl);
      },
    });
  };
  const again = ({ auth }: GitAccountView) => {
    if (auth === 'app') connect();
    else setPasting(true);
  };
  const problem = start.error === null ? null : gitProblem(start.error);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{name}</CardTitle>
        <CardDescription>
          Only your own sessions use your account. Commits are attributed to you. The token itself is never
          stored in a machine.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-5">
        <Loaded query={accounts} failure="Your git accounts could not be loaded" headingAs="h3">
          {({ items }) => {
            const own = items.filter((account) => isAtGitHost(account, host.host));
            return (
              <>
                {own.length === 0 && (
                  <p className="text-sm text-muted-foreground">No account is connected yet.</p>
                )}
                {own.map((account) => (
                  <Account
                    // A new token starts over.
                    key={`${account.id} ${account.createdAt}`}
                    account={account}
                    isNew={account.id === added}
                    canReconnect={account.auth === 'app' ? appAvailable : personalTokensAllowed}
                    onReconnect={() => {
                      again(account);
                    }}
                    onDisconnect={() => {
                      setRemoving(account);
                    }}
                  />
                ))}
              </>
            );
          }}
        </Loaded>
        {start.error !== null && (
          <Alert variant="destructive" title={problem?.title ?? 'Connecting could not start'}>
            {problem?.description ?? errorMessage(start.error)}
          </Alert>
        )}
        {!appAvailable && !personalTokensAllowed && (
          <Alert title="There is no way to connect yet">
            {appSupported
              ? `An administrator has to enter a ${name} App, or allow personal access tokens.`
              : 'An administrator has to allow personal access tokens.'}
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {appAvailable && (
            <Button size="sm" loading={start.isPending} onClick={connect}>
              Connect {name}
              <ExternalLink aria-hidden />
            </Button>
          )}
          {personalTokensAllowed && (
            <Button
              size="sm"
              variant={appAvailable ? 'ghost' : 'default'}
              aria-label={`Use an access token of ${name}`}
              onClick={() => {
                setPasting(true);
              }}
            >
              Use an access token
            </Button>
          )}
          {installUrl !== null && (
            <Button asChild size="sm" variant="ghost">
              <a href={installUrl} target="_blank" rel="noreferrer noopener">
                Choose repositories for the App
                <ExternalLink aria-hidden />
              </a>
            </Button>
          )}
        </div>
        {installUrl !== null && (
          <p className="text-xs text-muted-foreground">
            The App reaches only the repositories that it is installed on. Installing it on more of them is
            done at {name}, by you or by an owner of the organization there.
          </p>
        )}
        {host.allowedOwners.length > 0 && (
          <p className="text-xs text-muted-foreground">
            The organization allows repositories of: {host.allowedOwners.join(', ')}.
          </p>
        )}
      </CardContent>
      {pasting && (
        <TokenDialog
          host={host}
          onConnected={setAdded}
          onClose={() => {
            setPasting(false);
          }}
        />
      )}
      {removing && (
        <DisconnectDialog
          account={removing}
          onClose={() => {
            setRemoving(null);
          }}
        />
      )}
    </Card>
  );
}

function accountFacts({ auth, displayName, expiresAt, createdAt }: GitAccountView): Fact[] {
  return [
    ...(displayName === null ? [] : [{ name: 'Name', value: displayName }]),
    { name: 'Connected with', value: auth === 'app' ? 'The App' : 'An access token' },
    { name: 'Connected', value: <RelativeTime value={createdAt} /> },
    {
      name: 'Valid until',
      value:
        expiresAt === null
          ? 'No date known'
          : auth === 'app'
            ? `${formatDateTime(expiresAt)}, renewed when it is used`
            : formatDateTime(expiresAt),
    },
  ];
}

/** So that nobody finds out in the middle of their work. */
const ENDS_SOON_MS = 7 * 24 * 60 * 60_000;

function Account({
  account,
  isNew,
  canReconnect,
  onReconnect,
  onDisconnect,
}: {
  account: GitAccountView;
  /** Connected on this page a moment ago. */
  isNew: boolean;
  canReconnect: boolean;
  onReconnect: () => void;
  onDisconnect: () => void;
}) {
  const { slug } = useOrg();
  const { login, status, auth, expiresAt } = account;
  const check = useCheckGitAccount(slug, account.id);
  const { mutate } = check;
  useEffect(() => {
    if (isNew) mutate();
  }, [isNew, mutate]);
  const [endsSoon] = useState(
    () => auth === 'token' && expiresAt !== null && Date.parse(expiresAt) - Date.now() < ENDS_SOON_MS,
  );
  return (
    <section aria-label={login} className="grid grid-cols-1 gap-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">{login}</h3>
        <Badge variant={status === 'connected' ? 'success' : 'warning'}>
          {status === 'connected' ? 'Connected' : 'Connect again'}
        </Badge>
      </div>
      <Facts label={`Account ${login}`} facts={accountFacts(account)} />
      {status === 'reconnect_required' && (
        <Alert variant="warning" title="This account has to be connected again">
          The git host does not accept it any more. Until then, sessions can neither clone nor push with it.
        </Alert>
      )}
      {status === 'connected' && endsSoon && (
        <Alert variant="warning" title="This token ends soon">
          Make another one at the git host and use “Replace token”. Sessions that work with this account go on
          with the new one.
        </Alert>
      )}
      <CheckResult account={account} check={check} />
      <div className="flex flex-wrap gap-2">
        {status === 'reconnect_required' && canReconnect && (
          <Button size="sm" onClick={onReconnect} aria-label={`Reconnect ${login}`}>
            Reconnect
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          loading={check.isPending}
          aria-label={`Check ${login}`}
          onClick={() => {
            mutate();
          }}
        >
          Check
        </Button>
        {status === 'connected' && auth === 'token' && canReconnect && (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Replace the token of ${login}`}
            onClick={onReconnect}
          >
            Replace token
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive"
          aria-label={`Disconnect ${login}`}
          onClick={onDisconnect}
        >
          Disconnect
        </Button>
      </div>
    </section>
  );
}

/** What trying the account said. Nothing before somebody asked. */
function CheckResult({
  account: { auth },
  check,
}: {
  account: GitAccountView;
  check: ReturnType<typeof useCheckGitAccount>;
}) {
  if (check.isPending) return <LoadingLine>Asking the git host what this account may do</LoadingLine>;
  if (check.isError) {
    const problem = gitProblem(check.error);
    return (
      <Alert variant="destructive" title={problem?.title ?? 'The account could not be checked'}>
        {problem?.description ?? errorMessage(check.error)}
      </Alert>
    );
  }
  if (!check.data) return null;
  const { missing, repository, repositories } = check.data;
  const reach = `It reaches ${counted(repositories.total, 'repository')}${repositories.truncated ? ' or more' : ''}, ${String(repositories.private)} of them private.`;
  if (missing.length > 0) {
    return (
      <Alert variant="warning" title={`${auth === 'app' ? 'The App' : 'The token'} lacks a permission`}>
        For cloning, pushing and pull requests it also needs {permissionList(missing)}. {reach}
      </Alert>
    );
  }
  return (
    <Alert variant="success" title="The account works">
      {reach}
      {repository !== null && ` Tried on ${repository}, without changing anything there.`}
    </Alert>
  );
}

function TokenDialog({
  host,
  onConnected,
  onClose,
}: {
  host: GitHostView;
  onConnected: (accountId: string) => void;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const steps = TOKEN_STEPS[host.host];
  const connect = useConnectGitToken(slug);
  const [token, setToken] = useState('');
  const [missing, setMissing] = useState(false);
  const problem = connect.error === null ? null : gitProblem(connect.error);
  const submit = () => {
    const value = token.trim();
    setMissing(value === '');
    if (value === '') return;
    // Whatever comes of it, the token does not stay in the page.
    setToken('');
    void connect.run(
      { host: host.host, token: value },
      {
        onSuccess: ({ id, login }) => {
          onConnected(id);
          toast({ variant: 'success', title: `${login} is connected` });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent>
        <form
          noValidate
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!connect.isPending) submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Connect with an access token</DialogTitle>
            <DialogDescription>{steps.what}</DialogDescription>
          </DialogHeader>
          <ol className="grid list-decimal gap-1.5 pl-5 text-sm">
            <li>
              <a
                href={host.newTokenUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="rounded-sm underline underline-offset-4"
              >
                {steps.make} at {host.name}
                <ExternalLink aria-hidden className="ml-1 inline size-3" />
              </a>
            </li>
            {steps.then.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <Field
            label="Access token"
            required
            hint="It is stored encrypted and never shown again. A machine gets it for as long as git needs it."
            error={missing ? 'Paste the token.' : undefined}
          >
            <SecretInput
              value={token}
              onChange={(event) => {
                setToken(event.target.value);
              }}
            />
          </Field>
          {connect.error !== null && (
            <Alert variant="destructive" title={problem?.title ?? 'The account was not connected'}>
              {problem?.description ?? errorMessage(connect.error)}
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={connect.isPending}>
              Connect
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DisconnectDialog({ account, onClose }: { account: GitAccountView; onClose: () => void }) {
  const { slug } = useOrg();
  const remove = useRemoveGitAccount(slug);
  return (
    <ConfirmDialog
      title={`Disconnect ${account.login}?`}
      action="Disconnect"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(account.id, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${account.login} was disconnected` });
            onClose();
          },
        });
      }}
    >
      The stored credential is deleted. Sessions keep the files that they have, but can no longer fetch or
      push with this account.{' '}
      {account.auth === 'app'
        ? 'The App also loses its access to your account at the git host, for every organization here that uses the same App.'
        : 'The token itself still works until you delete it at the git host.'}
    </ConfirmDialog>
  );
}
