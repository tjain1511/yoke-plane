import {
  type ConnectorDetail,
  type ConnectorHarnessSignInStart,
  type ConnectorHarnessView,
  FinishConnectorHarnessSignIn,
  type HarnessKind,
  harnessRedirectAddress,
  HarnessSignInProblem,
  waitsAtPort,
} from '@yoke/contracts';
import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Panel,
  RelativeTime,
  Section,
  toast,
} from '@yoke/ui';
import { Link } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import {
  useCancelConnectorHarnessSignIn,
  useConnectorAddressKind,
  useEndConnectorHarnessSignIn,
  useFinishConnectorHarnessSignIn,
  useStartConnectorHarnessSignIn,
} from '../../api/harness-connectors-queries.ts';
import { useConnectors } from '../../api/queries.ts';
import { formatTime, sentence } from '../../lib/format.ts';
import { useEndOnLeave } from '../../lib/use-end-on-leave.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { useOrg } from '../shell/org-context.ts';
import { SignInBadge } from './connector-status.tsx';
import { ClientDialog } from './oauth-client.tsx';

const NOT_ALLOWED = 'Some servers do not allow an access to be kept like this. Check their terms.';

/**
 * Whether somebody has to enter a client before anybody can sign in, because the server registers nobody.
 * Where the server cannot be asked, a sign-in may work, and says so if it does not.
 */
export function useNeedsClient(connector: ConnectorDetail): 'asking' | boolean {
  const { slug } = useOrg();
  const { url, auth, needsCredential, oauth } = connector;
  const mayNeed = auth === 'oauth' && needsCredential && !oauth?.client;
  const kind = useConnectorAddressKind(slug, mayNeed ? url : null);
  if (!mayNeed) return false;
  return kind.isPending ? 'asking' : kind.data?.kind === 'own_application';
}

function ClientNeeded({ connector }: { connector: ConnectorDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Alert variant="warning" title="This server needs an OAuth application of your own">
        <p>
          It lets no program register itself, so nobody can sign in yet.{' '}
          {connector.manageable
            ? 'Make an application at the server, and enter its client ID here.'
            : 'An administrator has to make an application at the server, and enter its client ID here.'}
        </p>
        {connector.manageable && (
          <Button
            size="sm"
            className="mt-2"
            onClick={() => {
              setOpen(true);
            }}
          >
            Enter a client ID
          </Button>
        )}
      </Alert>
      {open && (
        <ClientDialog
          mustEnter
          connector={connector}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/** Somebody may look at the wrong one of two, for example after a sign-in was kept from a machine. */
function SameAddress({ connector: { id, url } }: { connector: ConnectorDetail }) {
  const { slug } = useOrg();
  const { data } = useConnectors(slug);
  const other = data?.items.find(
    (one) => one.id !== id && one.url === url && one.harnesses !== null && !one.needsCredential,
  );
  if (!other) return null;
  return (
    <Alert title={`You are signed in to ${other.displayName}, which has the same address`}>
      Your sessions can use{' '}
      <Link
        to="/o/$orgSlug/settings/connectors/$connectorId"
        params={{ orgSlug: slug, connectorId: other.id }}
        className="rounded-sm underline underline-offset-4"
      >
        that connector
      </Link>
      , and this one is not needed for it.
    </Alert>
  );
}

/** In place of the sign-in with the platform, for a connector that the harness connects to. */
export function HarnessSignInCard({ connector }: { connector: ConnectorDetail }) {
  const needsClient = useNeedsClient(connector);
  return (
    <Section
      title="Your sign-in"
      description="You sign in once, and all your sessions with the harness use it. Nobody else’s do."
    >
      <Panel>
        {connector.needsCredential && <SameAddress connector={connector} />}
        <ul aria-label="Your sign-in" className="grid grid-cols-1 gap-4">
          {(connector.harnesses ?? []).map((view) => (
            <HarnessLine key={view.harness} {...{ connector, view }} canSignIn={needsClient === false} />
          ))}
        </ul>
        {needsClient === true && <ClientNeeded connector={connector} />}
        <p className="text-sm text-muted-foreground">
          The harness connects by itself, so calls do not pass the connector gateway, and the agent on the
          machine could read the access it gets. That access ends after a while and is renewed here, not
          there. {NOT_ALLOWED}
        </p>
      </Panel>
    </Section>
  );
}

function HarnessLine({
  connector,
  view,
  canSignIn,
}: {
  connector: ConnectorDetail;
  view: ConnectorHarnessView;
  canSignIn: boolean;
}) {
  const { slug } = useOrg();
  const end = useEndConnectorHarnessSignIn(slug, connector.id);
  const [open, setOpen] = useState<'sign-in' | 'sign-out' | null>(null);
  const { harness, status, signedInAt } = view;
  const name = HARNESS_NAMES[harness];
  const close = () => {
    setOpen(null);
  };
  if (connector.auth === 'none') {
    return (
      <li className="text-sm">
        <span className="font-medium">{name}</span>: no sign-in is needed
      </li>
    );
  }
  return (
    <li className="grid grid-cols-1 gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{name}</span>
        <SignInBadge status={status} />
        {signedInAt !== null && status === 'signed_in' && (
          <span className="text-xs text-muted-foreground">
            since <RelativeTime value={signedInAt} />
          </span>
        )}
      </div>
      {status === 'sign_in_again' && (
        <Alert variant="warning" title="A new sign-in is needed">
          The last one ended at the server and could not be renewed. Your sessions go without this connector
          until then.
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {status !== 'signed_in' && canSignIn && (
          <Button
            size="sm"
            disabled={connector.status === 'disabled'}
            onClick={() => {
              setOpen('sign-in');
            }}
          >
            {status === 'signed_out' ? 'Sign in' : 'Sign in again'}
          </Button>
        )}
        {status !== 'signed_out' && (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive"
            onClick={() => {
              setOpen('sign-out');
            }}
          >
            Sign out
          </Button>
        )}
      </div>
      {open === 'sign-in' && <HarnessSignInDialog {...{ connector, harness }} onClose={close} />}
      {open === 'sign-out' && (
        <ConfirmDialog
          title={`Sign out of ${connector.displayName}?`}
          action="Sign out"
          destructive
          isPending={end.isPending}
          error={end.error}
          onClose={close}
          onConfirm={() => {
            end.mutate(harness, {
              onSuccess: () => {
                close();
                toast({ variant: 'success', title: `Signed out of ${connector.displayName}` });
              },
            });
          }}
        >
          The sign-in is deleted here, and your sessions go without this connector from their next message on.
          The server is not told: what a running machine has of it works there until it ends by itself. To end
          it at once, remove {name} among the connected apps of your account there.
        </ConfirmDialog>
      )}
    </li>
  );
}

function HarnessSignInDialog({
  connector,
  harness,
  onClose,
}: {
  connector: ConnectorDetail;
  harness: HarnessKind;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sign in to {connector.displayName}</DialogTitle>
          <DialogDescription>Once, for all your sessions with {HARNESS_NAMES[harness]}.</DialogDescription>
        </DialogHeader>
        <HarnessSignInForm
          {...{ connector, harness }}
          leave={
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
          }
          onDone={() => {
            onClose();
            toast({ variant: 'success', title: `You are signed in to ${connector.displayName}` });
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** What a person brings back from the browser. */
interface Returned {
  label: string;
  /** In place of what it is called in a sentence. */
  noun: string;
  /** Where it is. */
  where: string;
  hint: string;
  isIt: (text: string) => boolean;
  wrong: string;
  /** What the person should know before it starts. */
  before?: string;
}
const ADDRESS: Returned = {
  label: 'Address of that page',
  noun: 'address',
  where:
    'At the end your browser shows a page that cannot be opened. That is right: copy its whole address from the address bar.',
  hint: 'It starts with http://localhost.',
  isIt: (text) => text.includes('://'),
  wrong: 'This is not it. It starts with http://localhost and has “code=” in it.',
};
const CODE: Returned = {
  label: 'Code of that page',
  noun: 'code',
  where: 'At the end your browser shows a page of Antigravity with a code. Copy the code.',
  hint: 'It is on the page at antigravity.google.',
  isIt: () => true,
  wrong: 'This is not it. Copy only the code that the page shows.',
  before:
    'Antigravity shows its terms of service (antigravity.google/terms) before it can do this, and Yoke Plane goes on for you. It does not agree to Google using your data to improve Antigravity. Start only if you accept the terms.',
};
const returnedOf = (harness: HarnessKind): Returned => (harness === 'antigravity' ? CODE : ADDRESS);

const hostOf = (address: string) => URL.parse(address)?.host ?? 'the server';

interface FormProps {
  connector: ConnectorDetail;
  harness: HarnessKind;
  leave: ReactNode;
  onDone: () => void;
}

/** Asks for an address first, which takes the vendor's program a moment, and then for what comes back. */
export function HarnessSignInForm({ connector, harness, leave, onDone }: FormProps) {
  const { slug } = useOrg();
  const start = useStartConnectorHarnessSignIn(slug, connector.id);
  const [started, setStarted] = useState<ConnectorHarnessSignInStart>();
  const name = HARNESS_NAMES[harness];
  const { noun, before } = returnedOf(harness);
  if (started) {
    return (
      <Finish
        key={started.id}
        {...{ connector, harness, leave, started, onDone }}
        onAgain={() => {
          setStarted(undefined);
        }}
      />
    );
  }
  return (
    <div className="grid grid-cols-1 gap-5">
      <p className="text-sm">
        {name} asks {hostOf(connector.url ?? '')} for a page to sign in on. You open it in your browser, and
        bring back the {noun} that it ends with.
      </p>
      {before !== undefined && <p className="text-sm">{before}</p>}
      {start.error !== null && <Failed error={start.error} harness={harness} />}
      <DialogFooter>
        {leave}
        <Button
          loading={start.isPending}
          onClick={() => {
            void start.run(harness, { onSuccess: setStarted });
          }}
        >
          {start.error === null ? 'Start' : 'Try again'}
        </Button>
      </DialogFooter>
    </div>
  );
}

function Finish({
  connector,
  harness,
  leave,
  started,
  onDone,
  onAgain,
}: FormProps & { started: ConnectorHarnessSignInStart; onAgain: () => void }) {
  const { slug } = useOrg();
  const finish = useFinishConnectorHarnessSignIn(slug, connector.id, started.id);
  const open = useEndOnLeave(started.id, useCancelConnectorHarnessSignIn(slug, connector.id));
  const returned = returnedOf(harness);
  const [address, setAddress] = useState('');
  const client = connector.oauth?.client ?? null;
  const port = client?.callbackPort ?? null;
  const callbackPath = connector.harnesses?.find((view) => view.harness === harness)?.callbackPath;
  const [invalid, setInvalid] = useState<string>();
  if (finish.error !== null) {
    return (
      <div className="grid grid-cols-1 gap-5">
        <Failed error={finish.error} harness={harness} />
        <DialogFooter>
          {leave}
          <Button onClick={onAgain}>Start again</Button>
        </DialogFooter>
      </div>
    );
  }
  const submit = () => {
    const input = FinishConnectorHarnessSignIn.safeParse({ returnAddress: address });
    if (!input.success || !returned.isIt(address)) {
      setInvalid(address.trim() === '' ? `Paste the ${returned.noun}.` : returned.wrong);
      return;
    }
    setInvalid(undefined);
    setAddress('');
    const over = () => {
      open.current = false;
    };
    void finish.run(input.data.returnAddress, {
      onSuccess: () => {
        over();
        onDone();
      },
      onError: over,
    });
  };
  return (
    <form
      noValidate
      className="grid grid-cols-1 gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!finish.isPending) submit();
      }}
    >
      <ol className="grid list-decimal grid-cols-1 gap-3 pl-5 text-sm">
        <li>
          <div className="grid justify-items-start gap-2">
            Sign in on the page of the server, and allow {HARNESS_NAMES[harness]}. Yoke Plane never sees your
            password.
            <Button asChild>
              <a href={started.authorizationUrl} target="_blank" rel="noopener noreferrer">
                Open {hostOf(started.authorizationUrl)}
                <ExternalLink aria-hidden />
                <span className="sr-only">(in a new tab)</span>
              </a>
            </Button>
          </div>
        </li>
        {client && (port !== null || !waitsAtPort(harness)) && (
          <li>
            If the page says that the redirect address is wrong, your application at the server needs exactly{' '}
            <code className="font-mono text-xs wrap-anywhere">
              {harnessRedirectAddress(harness, port ?? 0, callbackPath)}
            </code>
            .
          </li>
        )}
        <li>{returned.where}</li>
        <li>Paste it here. It works once.</li>
      </ol>
      <Field
        label={returned.label}
        required
        error={invalid}
        hint={`${returned.hint} Until ${formatTime(started.expiresAt)}.`}
      >
        <Input
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
          }}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="font-mono"
          disabled={finish.isPending}
        />
      </Field>
      <DialogFooter>
        {leave}
        <Button type="submit" loading={finish.isPending}>
          Finish
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What to do about each problem, besides what the message says. */
const ADVICE: Partial<Record<HarnessSignInProblem, (harness: string) => string>> = {
  code_refused: () => 'It works once, for a few minutes. Start again for a new one.',
  refused: (harness) => `The server said no to ${harness}, or to your account.`,
  expired: () => 'It waited for some minutes, and then ended.',
  client_required: () => 'The client is under “OAuth client” on the page of the connector.',
};

function Failed({ error, harness }: { error: unknown; harness: HarnessKind }) {
  const details = hasCode(error, 'harness_sign_in_failed') ? error.details : {};
  const reason = HarnessSignInProblem.safeParse(details['reason']).data;
  const advice = reason && ADVICE[reason]?.(HARNESS_NAMES[harness]);
  return (
    <Alert variant="destructive" title="You are not signed in">
      <p className="wrap-anywhere">{sentence(errorMessage(error))}</p>
      {advice && <p>{advice}</p>}
    </Alert>
  );
}
