import {
  CallbackPort,
  type ConnectorDetail,
  harnessRedirectAddress,
  PutConnectorOAuth,
} from '@yoke/contracts';
import {
  Alert,
  Badge,
  Button,
  CodeBlock,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  type Fact,
  Facts,
  Field,
  FormSection,
  Input,
  Panel,
  RadioGroup,
  RadioGroupItem,
  SaveBar,
  SecretInput,
  Section,
  toast,
} from '@yoke/ui';
import { type ReactNode, useState } from 'react';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { usePutConnectorOAuth } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { useOrg } from '../shell/org-context.ts';

type Source = 'automatic' | 'entered';
type ClientField = 'clientId' | 'clientSecret' | 'callbackPort' | 'scopes';
type Problems = Partial<Record<ClientField, string>>;

const FIELDS: Record<string, ClientField> = {
  'client.clientId': 'clientId',
  'client.clientSecret': 'clientSecret',
  'client.callbackPort': 'callbackPort',
  scopes: 'scopes',
};
/** A problem with one scope is a problem of the field that holds them all. */
const fieldOf = (path: string): ClientField | undefined => FIELDS[path.replace(/^scopes\..*/, 'scopes')];

/** Where the server sends browsers back to. The API uses the public address, which is this one. */
export const redirectAddress = () => `${location.origin}/oauth/connectors/callback`;

/** What to register at the server for a connector of harnesses. Each program may have a path of its own. */
function harnessAddresses(
  { harnesses }: ConnectorDetail,
  port: number,
): { title: string; address: string }[] {
  const views = harnesses ?? [];
  const isOne = new Set(views.map(({ callbackPath }) => callbackPath)).size < 2;
  return (isOne ? views.slice(0, 1) : views).map(({ harness, callbackPath }) => ({
    title: isOne ? 'Redirect address' : `Redirect address for ${HARNESS_NAMES[harness]}`,
    address: harnessRedirectAddress(port, callbackPath),
  }));
}

/**
 * The program of a harness really waits at its port in the sign-in service, where two people cannot use the
 * same one at a time. So it is seldom the same.
 */
const anyPort = () => String(20_000 + Math.floor(Math.random() * 10_000));

export interface ClientFormProps {
  connector: ConnectorDetail;
  /** The server registers nobody, so there is nothing to choose. */
  mustEnter?: boolean;
  submitLabel: string;
  onSaved: () => void;
  /** For example a button that closes the dialog. */
  leave?: ReactNode;
}

/** How the platform introduces itself at the server that people sign in at. */
export function ClientForm({ connector, mustEnter = false, submitLabel, onSaved, leave }: ClientFormProps) {
  const { slug } = useOrg();
  const put = usePutConnectorOAuth(slug, connector.id);
  const client = connector.oauth?.client ?? null;
  const entered = client?.source === 'entered' ? client : null;
  const [source, setSource] = useState<Source>(mustEnter || entered ? 'entered' : 'automatic');
  const [clientId, setClientId] = useState(entered?.clientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const forHarness = connector.harnesses !== null;
  const [port, setPort] = useState(() => String(entered?.callbackPort ?? anyPort()));
  const isPort = CallbackPort.safeParse(Number(port)).success;
  const [scopes, setScopes] = useState((connector.oauth?.scopes ?? []).join(' '));
  const [problems, setProblems] = useState<Problems>({});
  const addresses = forHarness
    ? harnessAddresses(connector, isPort ? Number(port) : 0)
    : [{ title: 'Redirect address', address: redirectAddress() }];
  const keepsSecret = entered?.hasSecret === true && clientId.trim() === entered.clientId;

  const show = (issues: { path: string; message: string }[]) => {
    const found: Problems = {};
    for (const { path, message } of issues) {
      const field = fieldOf(path);
      if (field) found[field] ??= sentence(message);
    }
    setProblems(found);
  };
  const submit = () => {
    const parsed = PutConnectorOAuth.safeParse({
      client:
        source === 'automatic'
          ? null
          : {
              clientId,
              ...(clientSecret.trim() !== '' && { clientSecret: clientSecret.trim() }),
              ...(forHarness && { callbackPort: Number(port) }),
            },
      scopes: scopes.split(/\s+/).filter((scope) => scope !== ''),
    });
    if (source === 'entered' && clientId.trim() === '') {
      setProblems({ clientId: 'Enter the client ID.' });
      return;
    }
    if (source === 'entered' && forHarness && !isPort) {
      setProblems({ callbackPort: 'Enter a number from 1024 to 65535.' });
      return;
    }
    if (!parsed.success) {
      show(parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })));
      return;
    }
    setProblems({});
    // Whatever comes of it, the secret does not stay in the page.
    setClientSecret('');
    void put.run(parsed.data, {
      onSuccess: onSaved,
      onError: (error) => {
        show(invalidFields(error));
      },
    });
  };

  return (
    <form
      noValidate
      className="grid grid-cols-1 gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!put.isPending) submit();
      }}
    >
      <FormSection>
        {!mustEnter && (
          <Field label="Client">
            <RadioGroup
              value={source}
              onValueChange={(value) => {
                setSource(value as Source);
                setProblems({});
              }}
            >
              <RadioGroupItem
                value="automatic"
                label="Register automatically"
                description="At the first sign-in, if the server allows it."
              />
              <RadioGroupItem
                value="entered"
                label="Enter a client"
                description="One that you made at the server."
              />
            </RadioGroup>
          </Field>
        )}
        {source === 'entered' && (
          <>
            <div className="grid grid-cols-1 gap-2">
              <p className="text-sm text-muted-foreground">
                Make a client at the server with exactly{' '}
                {addresses.length > 1 ? 'these redirect addresses' : 'this redirect address'}:
              </p>
              {addresses.map(({ title, address }) => (
                <CodeBlock key={title} title={title} code={address} wrap />
              ))}
              {forHarness && (
                <p className="text-sm text-muted-foreground">
                  Nothing opens there, and that is right: you copy the address at the end. Some servers take
                  an address without https only from an application that uses PKCE, which you turn on there.
                </p>
              )}
            </div>
            {forHarness && (
              <Field
                label="Port"
                required
                hint="Part of the redirect address. Change it if your application has another one already."
                error={problems.callbackPort}
              >
                <Input
                  inputMode="numeric"
                  autoComplete="off"
                  className="font-mono"
                  value={port}
                  onChange={(event) => {
                    setPort(event.target.value.trim());
                  }}
                />
              </Field>
            )}
            <Field label="Client ID" required error={problems.clientId}>
              <Input
                autoComplete="off"
                spellCheck={false}
                value={clientId}
                onChange={(event) => {
                  setClientId(event.target.value);
                }}
              />
            </Field>
            <Field
              label="Client secret"
              hint={
                keepsSecret
                  ? 'Leave it empty to keep the stored one.'
                  : 'Only if the server gave you one. It is stored encrypted and never shown again.'
              }
              error={problems.clientSecret}
            >
              <SecretInput
                value={clientSecret}
                onChange={(event) => {
                  setClientSecret(event.target.value);
                }}
              />
            </Field>
          </>
        )}
        <Field
          label="Scopes"
          hint="What to ask for, separated by spaces. Leave it empty for what the server names itself."
          error={problems.scopes}
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            value={scopes}
            onChange={(event) => {
              setScopes(event.target.value);
            }}
          />
        </Field>
      </FormSection>
      {put.error !== null && Object.keys(problems).length === 0 && (
        <Alert variant="destructive" title="The client was not saved">
          {errorMessage(put.error)}
        </Alert>
      )}
      <SaveBar>
        {leave}
        <Button type="submit" loading={put.isPending}>
          {submitLabel}
        </Button>
      </SaveBar>
    </form>
  );
}

function clientFacts(connector: ConnectorDetail): Fact[] {
  const { oauth } = connector;
  const client = oauth?.client ?? null;
  const scopes = oauth?.scopes ?? [];
  return [
    {
      name: 'Client',
      value:
        client === null ? (
          'Registers itself at the first sign-in, if the server allows it'
        ) : (
          <span className="inline-flex flex-wrap items-center gap-2">
            <code className="font-mono text-xs wrap-anywhere">{client.clientId}</code>
            <Badge variant="outline">{client.source === 'entered' ? 'Entered' : 'Registered'}</Badge>
          </span>
        ),
    },
    ...(client ? [{ name: 'Client secret', value: client.hasSecret ? 'Stored' : 'None' }] : []),
    ...(client && client.callbackPort !== null
      ? harnessAddresses(connector, client.callbackPort).map(({ title, address }) => ({
          name: title,
          value: <code className="font-mono text-xs wrap-anywhere">{address}</code>,
        }))
      : []),
    {
      name: 'Asks for',
      value:
        scopes.length === 0 ? (
          'What the server names itself'
        ) : (
          <code className="font-mono text-xs wrap-anywhere">{scopes.join(' ')}</code>
        ),
    },
  ];
}

/** For whoever manages the connector. Most servers never need it. */
export function ClientCard({ connector }: { connector: ConnectorDetail }) {
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
  };
  return (
    <Section
      title="OAuth client"
      description={`How ${connector.harnesses ? 'the program of the harness' : 'this product'} introduces itself at the server. Most servers let it register itself; for others, make a client there and enter it here.`}
    >
      <Panel>
        <Facts label="OAuth client" facts={clientFacts(connector)} />
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setOpen(true);
            }}
          >
            Change client
          </Button>
        </div>
      </Panel>
      {open && <ClientDialog connector={connector} onClose={close} />}
    </Section>
  );
}

export function ClientDialog({
  connector,
  mustEnter = false,
  onClose,
}: Pick<ClientFormProps, 'connector' | 'mustEnter'> & { onClose: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>OAuth client of {connector.displayName}</DialogTitle>
          <DialogDescription>
            Another client ends every sign-in that was made with the one before. Everybody then has to sign in
            again.
          </DialogDescription>
        </DialogHeader>
        <ClientForm
          connector={connector}
          mustEnter={mustEnter}
          submitLabel="Save"
          leave={
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
          }
          onSaved={() => {
            toast({ variant: 'success', title: 'The client was saved' });
            onClose();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
