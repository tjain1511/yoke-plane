import { type ConnectorDetail, PutConnectorOAuth } from '@yoke/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeBlock,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  RadioGroup,
  RadioGroupItem,
  SecretInput,
  toast,
} from '@yoke/ui';
import { type ReactNode, useState } from 'react';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { usePutConnectorOAuth } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { type Fact, Facts } from '../settings/provider-status.tsx';
import { useOrg } from '../shell/org-context.ts';

type Source = 'automatic' | 'entered';
type ClientField = 'clientId' | 'clientSecret' | 'scopes';
type Problems = Partial<Record<ClientField, string>>;

const FIELDS: Record<string, ClientField> = {
  'client.clientId': 'clientId',
  'client.clientSecret': 'clientSecret',
  scopes: 'scopes',
};
/** A problem with one scope is a problem of the field that holds them all. */
const fieldOf = (path: string): ClientField | undefined => FIELDS[path.replace(/^scopes\..*/, 'scopes')];

/** Where the server sends browsers back to. The API uses the public address, which is this one. */
const redirectAddress = () => `${location.origin}/oauth/connectors/callback`;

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
  const [scopes, setScopes] = useState((connector.oauth?.scopes ?? []).join(' '));
  const [problems, setProblems] = useState<Problems>({});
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
          : { clientId, ...(clientSecret.trim() !== '' && { clientSecret: clientSecret.trim() }) },
      scopes: scopes.split(/\s+/).filter((scope) => scope !== ''),
    });
    if (source === 'entered' && clientId.trim() === '') {
      setProblems({ clientId: 'Enter the client ID.' });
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
      className="grid grid-cols-1 gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!put.isPending) submit();
      }}
    >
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
              Make a client at the server with exactly this redirect address:
            </p>
            <CodeBlock title="Redirect address" code={redirectAddress()} wrap />
          </div>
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
      {put.error !== null && Object.keys(problems).length === 0 && (
        <Alert variant="destructive" title="The client was not saved">
          {errorMessage(put.error)}
        </Alert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {leave}
        <Button type="submit" loading={put.isPending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function clientFacts({ oauth }: ConnectorDetail): Fact[] {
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
    <Card>
      <CardHeader>
        <CardTitle as="h2">OAuth client</CardTitle>
        <CardDescription>
          How this product introduces itself at the server. Most servers let it register itself; for others,
          make a client there and enter it here.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4">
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
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>OAuth client of {connector.displayName}</DialogTitle>
            <DialogDescription>
              Another client ends every sign-in that was made with the one before. Everybody then has to sign
              in again.
            </DialogDescription>
          </DialogHeader>
          <ClientForm
            connector={connector}
            submitLabel="Save"
            leave={
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
            }
            onSaved={() => {
              toast({ variant: 'success', title: 'The client was saved' });
              close();
            }}
          />
        </DialogContent>
      </Dialog>
    </Card>
  );
}
