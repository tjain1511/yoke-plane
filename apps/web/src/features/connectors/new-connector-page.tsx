import {
  type ConnectorAddressKind,
  type ConnectorAuth,
  type ConnectorCredentialMode,
  type ConnectorDetail,
  type ConnectorScope,
  type ConnectorTransport,
  type HarnessKind,
  harnessRedirectAddress,
  waitsAtPort,
} from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Field,
  FormSection,
  Input,
  Label,
  LoadingLine,
  PageHeader,
  Panel,
  RadioGroup,
  RadioGroupItem,
  SaveBar,
  Textarea,
} from '@yoke/ui';
import { type ReactNode, useId, useState } from 'react';
import { errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import { useCheckConnectorAddress } from '../../api/harness-connectors-queries.ts';
import { usePlugin } from '../../api/plugins-queries.ts';
import { useConnector, useConnectors, useCreateConnector } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { Step } from '../settings/steps.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { canSetCredential, CredentialFields } from './connector-credential.tsx';
import { SignInStep } from './connector-sign-in.tsx';
import { credentialTitle, toolCount } from './connector-status.tsx';
import { DEFAULT_HINTS, RefreshTools } from './connector-tools.tsx';
import { HarnessSignInForm, useNeedsClient } from './harness-sign-in.tsx';
import { ClientForm, redirectAddress } from './oauth-client.tsx';
import {
  check,
  EMPTY,
  isField,
  type NewConnectorValues,
  type OfPlugin,
  type Problems,
  problemsIn,
  stepOf,
  suggestName,
  valuesFor,
} from './new-connector-values.ts';

const STEPS = ['Access', 'Connection', 'Sign-in', 'Name', 'Credential', 'Tools'] as const;
/** People sign in at the server instead of pasting a credential. */
const OAUTH_STEPS = STEPS.map((step) => (step === 'Credential' ? 'Your account' : step));
const stepsFor = (auth: ConnectorAuth) => (auth === 'oauth' ? OAUTH_STEPS : STEPS);

export function NewConnectorPage() {
  useDocumentTitle('Add a connector');
  const { access } = useOrg();
  const { connector, plugin, server } = useSearch({ from: '/o/$orgSlug/settings/connectors/new' });
  if (!access.useConnectors) return <NoPermission need="the member role to use connectors" />;
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Add a connector"
        description="An MCP server whose tools agents can call. By default they ask before every call, in the mode Auto too."
      />
      {connector ? (
        <SavedSteps connectorId={connector} />
      ) : plugin && server !== undefined ? (
        <LoadServer pluginId={plugin} server={server} />
      ) : (
        <LoadTransports />
      )}
    </div>
  );
}

function LoadTransports() {
  const { slug } = useOrg();
  const connectors = useConnectors(slug);
  return (
    <Loaded query={connectors} failure="What a connector can use could not be loaded">
      {({ offeredTransports, offeredHarnesses }) => (
        <FirstSteps transports={offeredTransports} offeredHarnesses={offeredHarnesses} />
      )}
    </Loaded>
  );
}

/** For a server that a plugin has at an address. The plugin decides where it is and who has it. */
function LoadServer({ pluginId, server: name }: { pluginId: string; server: string }) {
  const { slug, access } = useOrg();
  const found = usePlugin(slug, pluginId);
  return (
    <Loaded query={found} failure="The plugin could not be loaded">
      {(plugin) => {
        const server = plugin.contents.remoteServers.find((one) => one.name === name);
        if (!server) {
          return (
            <Alert variant="destructive" title="The plugin has no such server">
              {plugin.name} has no MCP server {name} with an address. It may have been updated meanwhile.
            </Alert>
          );
        }
        if (plugin.scope !== 'personal' && !access.manageSharedConnectors) {
          return <NoPermission need="the administrator role to add a connector for a shared plugin" />;
        }
        const used = plugin.servers.find((one) => one.place === 'connector' && one.name === name)?.connector;
        return (
          <FirstSteps transports={['http']} of={{ plugin, server, replaces: used?.own ? used : undefined }} />
        );
      }}
    </Loaded>
  );
}

/** What belongs to the connector itself. Nothing is stored before the end of the last of these. */
function FirstSteps({
  transports,
  offeredHarnesses = [],
  of,
}: {
  transports: ConnectorTransport[];
  offeredHarnesses?: HarnessKind[];
  of?: OfPlugin;
}) {
  const { slug, access } = useOrg();
  const navigate = useNavigate();
  const create = useCreateConnector(slug);
  const idempotencyKey = useIdempotencyKey();
  const [step, setStep] = useState(0);
  const [values, setValues] = useState<NewConnectorValues>(of ? valuesFor(of) : EMPTY);
  const [problems, setProblems] = useState<Problems>({});
  const { scope, transport, auth } = values;

  const change = (next: Partial<NewConnectorValues>) => {
    setValues((current) => ({ ...current, ...next }));
    setProblems((current) =>
      Object.fromEntries(Object.entries(current).filter(([field]) => !(field in next))),
    );
  };
  const show = (found: Problems) => {
    setProblems(found);
    const place = stepOf(found);
    if (place >= 0) setStep(place);
  };
  const next = () => {
    const checked = check(values, of);
    const here = checked.ok ? {} : problemsIn(step, checked.problems);
    setProblems(here);
    if (Object.keys(here).length > 0) return;
    if (step < 3) {
      setStep(step + 1);
      return;
    }
    if (!checked.ok) {
      show(checked.problems);
      return;
    }
    const { input } = checked;
    create.mutate(
      { input, idempotencyKey: idempotencyKey(input) },
      {
        onSuccess: ({ id }) => {
          void navigate({
            to: '/o/$orgSlug/settings/connectors/new',
            params: { orgSlug: slug },
            search: { connector: id },
            replace: true,
          });
        },
        onError: (error) => {
          if (hasCode(error, 'conflict')) {
            // About the plugin, of which nothing can be corrected here.
            const aboutName = !of || errorMessage(error).includes('name');
            if (aboutName) show({ name: sentence(errorMessage(error)) });
          } else if (hasCode(error, 'connector_not_allowed')) {
            show({ [transport === 'http' ? 'url' : 'command']: sentence(errorMessage(error)) });
          } else {
            const found = invalidFields(error).flatMap(({ path, message }) => {
              const [field] = path.split('.');
              return isField(field) ? [[field, message]] : [];
            });
            show(Object.fromEntries(found) as Problems);
          }
        },
      },
    );
  };
  const explained = Object.keys(problems).length > 0;

  const titles = ['Who can use it?', 'Where is the server?', 'How does it sign in?', 'What is it called?'];
  const fields: ReactNode[] = [
    <AccessFields key="access" of={of} values={values} problems={problems} onChange={change} />,
    <ConnectionFields
      key="connection"
      of={of}
      values={values}
      problems={problems}
      canRunCommands={
        transports.includes('stdio') && access.manageSharedConnectors && scope === 'organization'
      }
      offeredHarnesses={offeredHarnesses}
      onChange={change}
    />,
    <SignInFields key="sign-in" values={values} problems={problems} onChange={change} />,
    <NameFields key="name" values={values} problems={problems} onChange={change} />,
  ];
  return (
    <Step steps={stepsFor(auth)} index={step} title={titles[step] ?? ''}>
      <form
        noValidate
        className="grid grid-cols-1 gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!create.isPending) next();
        }}
      >
        <FormSection>{fields[step]}</FormSection>
        {create.isError && !explained && (
          <Alert variant="destructive" title="The connector was not created">
            {errorMessage(create.error)}
          </Alert>
        )}
        <SaveBar>
          {step === 0 ? (
            <Button asChild variant="outline">
              <Link to="/o/$orgSlug/settings/connectors" params={{ orgSlug: slug }}>
                Cancel
              </Link>
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setStep(step - 1);
              }}
            >
              Back
            </Button>
          )}
          <Button type="submit" loading={create.isPending}>
            {step < 3 ? 'Continue' : 'Create connector'}
          </Button>
        </SaveBar>
      </form>
    </Step>
  );
}

interface FieldsProps {
  of?: OfPlugin | undefined;
  values: NewConnectorValues;
  problems: Problems;
  onChange: (change: Partial<NewConnectorValues>) => void;
}

/** Not a choice: whoever has the plugin has its connector. */
const WHO_WITH_PLUGIN: Record<OfPlugin['plugin']['scope'], string> = {
  personal: 'Only you see it, as the plugin.',
  organization: 'Everyone in the organization sees it among the connectors.',
  project:
    'The plugin belongs to a project, but connectors belong to the organization: everyone in it sees this one among the connectors.',
};

function AccessFields({ of, values, problems, onChange }: FieldsProps) {
  const { access } = useOrg();
  const { scope, credentialMode } = values;
  return (
    <>
      {of ? (
        <Alert title={`Sessions with the plugin ${of.plugin.name} have it, and no others`}>
          {WHO_WITH_PLUGIN[of.plugin.scope]}
          {of.replaces &&
            ` It takes the place of ${of.replaces.displayName}: everybody’s credentials and all rules for that one are deleted.`}
        </Alert>
      ) : (
        <Field label="Who can use it" error={problems.scope}>
          <RadioGroup
            value={scope}
            onValueChange={(value) => {
              const next = value as ConnectorScope;
              // Only a shared connector can run a command.
              onChange({ scope: next, ...(next === 'personal' && { transport: 'http' }) });
            }}
          >
            <RadioGroupItem value="personal" label="Only me" description="Nobody else sees it." />
            <RadioGroupItem
              value="organization"
              label="Everyone in the organization"
              disabled={!access.manageSharedConnectors}
              description={
                access.manageSharedConnectors
                  ? 'Members can select it for their sessions.'
                  : 'Only administrators can add a shared connector.'
              }
            />
          </RadioGroup>
        </Field>
      )}
      {scope === 'organization' && (
        <Field label="Whose credential" error={problems.credentialMode}>
          <RadioGroup
            value={credentialMode}
            onValueChange={(value) => {
              onChange({ credentialMode: value as ConnectorCredentialMode });
            }}
          >
            <RadioGroupItem
              value="per_user"
              label="Everybody adds their own"
              description="The other system sees who acts."
            />
            <RadioGroupItem
              value="shared"
              label="One for the organization"
              description="Every member acts as the same account. Administrators manage it."
            />
          </RadioGroup>
        </Field>
      )}
    </>
  );
}

function ConnectionFields({
  of,
  values,
  problems,
  canRunCommands,
  offeredHarnesses,
  onChange,
}: FieldsProps & { canRunCommands: boolean; offeredHarnesses: HarnessKind[] }) {
  const { transport, url, command, args, environment } = values;
  return (
    <>
      {canRunCommands && (
        <Field label="Transport" error={problems.transport}>
          <RadioGroup
            value={transport}
            onValueChange={(value) => {
              onChange({ transport: value as ConnectorTransport, auth: 'bearer_token' });
            }}
          >
            <RadioGroupItem value="http" label="HTTP" description="A server with an address." />
            <RadioGroupItem
              value="stdio"
              label="Command on the gateway"
              description="A program that speaks MCP over its input and output."
            />
          </RadioGroup>
        </Field>
      )}
      {transport === 'http' ? (
        <>
          <Field
            label="Address"
            required
            hint={
              of
                ? `From the plugin ${of.plugin.name}. Your credentials go there, so check that it is the server you expect.`
                : 'Streamable HTTP. Everybody who can use the connector can read it, so put no key in it.'
            }
            error={problems.url}
          >
            <Input
              type="url"
              readOnly={of !== undefined}
              autoComplete="off"
              placeholder="https://mcp.example.com/mcp"
              value={url}
              onChange={(event) => {
                onChange({ url: event.target.value });
              }}
            />
          </Field>
          {!of && <SameAddress url={url} />}
          {!of && (
            <AddressCheck
              key={url}
              url={url}
              offersHarness={offeredHarnesses.length > 0}
              redirect={
                values.harnesses.length === 0
                  ? redirectAddress()
                  : values.harnesses.some(waitsAtPort)
                    ? 'an address at http://localhost, which that step shows'
                    : harnessRedirectAddress('antigravity', 0)
              }
              onChange={onChange}
            />
          )}
          {!of && offeredHarnesses.length > 0 && (
            <WhoConnects {...{ values, problems, offeredHarnesses, onChange }} />
          )}
        </>
      ) : (
        <>
          <Alert variant="warning" title="The command runs without a sandbox">
            It runs on the host of the gateway, with the rights of the gateway, and can reach what the gateway
            can reach. Use only programs that you trust completely.
          </Alert>
          <Field label="Command" required error={problems.command}>
            <Input
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              value={command}
              onChange={(event) => {
                onChange({ command: event.target.value });
              }}
            />
          </Field>
          <Field label="Arguments" hint="One per line. Everybody can read them." error={problems.args}>
            <Textarea
              rows={3}
              spellCheck={false}
              className="font-mono"
              value={args}
              onChange={(event) => {
                onChange({ args: event.target.value });
              }}
            />
          </Field>
          <Field
            label="Variables"
            hint="One NAME=value per line. Not for secrets: the credential has a field of its own."
            error={problems.environment}
          >
            <Textarea
              rows={3}
              spellCheck={false}
              className="font-mono"
              value={environment}
              onChange={(event) => {
                onChange({ environment: event.target.value });
              }}
            />
          </Field>
        </>
      )}
    </>
  );
}

/** Two of the same are seldom what somebody wants: each has its own sign-in and rules. */
function SameAddress({ url }: { url: string }) {
  const { slug } = useOrg();
  const { data } = useConnectors(slug);
  const other = data?.items.find((one) => one.url !== null && one.url === url.trim());
  if (!other) return null;
  return (
    <Alert title="There is a connector with this address already">
      It is{' '}
      <Link
        to="/o/$orgSlug/settings/connectors/$connectorId"
        params={{ orgSlug: slug, connectorId: other.id }}
        className="rounded-sm underline underline-offset-4"
      >
        {other.displayName}
      </Link>
      . Another one has a sign-in and rules of its own.
    </Alert>
  );
}

/** What an address says, and what that means for the next steps. */
const ADDRESS_KINDS: Record<ConnectorAddressKind, { title: string; text: string }> = {
  open: { title: 'It needs no sign-in', text: 'The server answered without one.' },
  sign_in: {
    title: 'People sign in there with OAuth',
    text: 'It lets programs register themselves. Some servers then still refuse programs that they do not know, which only shows at the first sign-in.',
  },
  own_application: {
    title: 'This server needs an OAuth application of your own',
    text: 'It lets no program register itself. Create an application at the provider, and enter its client ID in a later step.',
  },
  unknown: {
    title: 'It does not say how to sign in',
    text: 'The server answered, but not in a way that is known here. Its documentation should say what it needs, often a token.',
  },
  unreachable: { title: 'It did not answer', text: 'Check the address.' },
};

function AddressCheck({
  url,
  offersHarness,
  redirect,
  onChange,
}: {
  url: string;
  offersHarness: boolean;
  /** What an application there has to be registered with. */
  redirect: string;
  onChange: FieldsProps['onChange'];
}) {
  const { slug } = useOrg();
  const check = useCheckConnectorAddress(slug);
  const kind = check.data?.kind;
  const found = kind && ADDRESS_KINDS[kind];
  const mayBeClosed = offersHarness && (kind === 'sign_in' || kind === 'own_application');
  return (
    <div className="grid grid-cols-1 justify-items-start gap-3">
      <Button
        size="sm"
        variant="outline"
        disabled={!URL.canParse(url.trim())}
        loading={check.isPending}
        onClick={() => {
          check.mutate(url.trim(), {
            onSuccess: ({ kind: answer }) => {
              if (answer === 'open') onChange({ auth: 'none' });
              if (answer === 'sign_in' || answer === 'own_application') onChange({ auth: 'oauth' });
            },
          });
        }}
      >
        Check the address
      </Button>
      {found && (
        <Alert variant={kind === 'unreachable' ? 'warning' : 'info'} title={found.title} className="w-full">
          {found.text}
          {kind === 'own_application' && ` Its redirect address has to be ${redirect}.`}
          {mayBeClosed &&
            ' If it only admits official clients, let the harness connect instead of the gateway.'}
        </Alert>
      )}
      {check.isError && (
        <Alert variant="destructive" title="The address could not be checked" className="w-full">
          {errorMessage(check.error)}
        </Alert>
      )}
    </div>
  );
}

/** The gateway for all harnesses, or the own program of some. */
function WhoConnects({
  values: { harnesses },
  problems,
  offeredHarnesses,
  onChange,
}: FieldsProps & { offeredHarnesses: HarnessKind[] }) {
  const id = useId();
  const isHarness = harnesses.length > 0;
  return (
    <>
      <Field label="Who connects" error={problems.harnesses}>
        <RadioGroup
          value={isHarness ? 'harness' : 'gateway'}
          onValueChange={(value) => {
            onChange(
              value === 'harness'
                ? { harnesses: offeredHarnesses, auth: 'oauth', credentialMode: 'per_user' }
                : { harnesses: [] },
            );
          }}
        >
          <RadioGroupItem
            value="gateway"
            label="The gateway"
            description="For every harness. The credential never reaches a machine, and every call is checked here."
          />
          <RadioGroupItem
            value="harness"
            label="The harness"
            description="For servers that only admit official clients. People sign in once, and their own sessions get an access that the agent could read. The terms of the server may not allow it."
          />
        </RadioGroup>
      </Field>
      {isHarness && offeredHarnesses.length > 1 && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">For sessions with</legend>
          {offeredHarnesses.map((harness) => (
            <div key={harness} className="flex items-center gap-2">
              <Checkbox
                id={`${id}-${harness}`}
                checked={harnesses.includes(harness)}
                // The last one stays: without any, the gateway would connect.
                disabled={harnesses.length === 1 && harnesses.includes(harness)}
                onCheckedChange={(checked) => {
                  onChange({
                    harnesses: offeredHarnesses.filter((one) =>
                      one === harness ? checked === true : harnesses.includes(one),
                    ),
                  });
                }}
              />
              <Label htmlFor={`${id}-${harness}`}>{HARNESS_NAMES[harness]}</Label>
            </div>
          ))}
        </fieldset>
      )}
    </>
  );
}

function SignInFields({ values, problems, onChange }: FieldsProps) {
  const { transport, auth, headerName, credentialVariable, harnesses } = values;
  const http = transport === 'http';
  const ofHarness = http && harnesses.length > 0;
  return (
    <>
      <Field label="Signs in with" error={problems.auth}>
        <RadioGroup
          value={auth}
          onValueChange={(value) => {
            onChange({ auth: value as ConnectorAuth });
          }}
        >
          {http && (
            <RadioGroupItem
              value="oauth"
              label="OAuth"
              description="People sign in at the server itself. Nobody pastes a key."
            />
          )}
          {!ofHarness && (
            <RadioGroupItem
              value="bearer_token"
              label={http ? 'Bearer token' : 'Token in a variable'}
              description={
                http
                  ? 'An API key or access token in the header Authorization.'
                  : 'The command gets the token in an environment variable.'
              }
            />
          )}
          {http && !ofHarness && (
            <RadioGroupItem
              value="static_header"
              label="Header with a key"
              description="For servers that expect the key in a header of their own."
            />
          )}
          <RadioGroupItem value="none" label="No sign-in" description="The server takes calls from anyone." />
        </RadioGroup>
      </Field>
      {http && auth === 'static_header' && (
        <Field label="Name of the header" required error={problems.headerName}>
          <Input
            autoComplete="off"
            placeholder="X-Api-Key"
            value={headerName}
            onChange={(event) => {
              onChange({ headerName: event.target.value });
            }}
          />
        </Field>
      )}
      {!http && auth === 'bearer_token' && (
        <Field label="Name of the variable" required error={problems.credentialVariable}>
          <Input
            autoComplete="off"
            placeholder="API_TOKEN"
            value={credentialVariable}
            onChange={(event) => {
              onChange({ credentialVariable: event.target.value });
            }}
          />
        </Field>
      )}
    </>
  );
}

function NameFields({ values, problems, onChange }: FieldsProps) {
  const { displayName, name } = values;
  return (
    <>
      <Field
        label="Name"
        required
        hint="What people see. It can be changed later."
        error={problems.displayName}
      >
        <Input
          autoComplete="off"
          value={displayName}
          onChange={(event) => {
            const next = event.target.value;
            // Follows along until somebody writes another one.
            onChange({
              displayName: next,
              ...(name === suggestName(displayName) && { name: suggestName(next) }),
            });
          }}
        />
      </Field>
      <Field
        label="Short name"
        required
        hint={`Agents call the tools ${name || 'name'}__…. Up to 24 lower-case letters, digits and hyphens. It cannot be changed later.`}
        error={problems.name}
      >
        <Input
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          value={name}
          onChange={(event) => {
            onChange({ name: event.target.value });
          }}
        />
      </Field>
    </>
  );
}

function SavedSteps({ connectorId }: { connectorId: string }) {
  const { slug } = useOrg();
  const connector = useConnector(slug, connectorId);
  return (
    <Loaded query={connector} failure="The connector could not be loaded">
      {(data) => <LastSteps connector={data} />}
    </Loaded>
  );
}

/** With a client first, where the server registers nobody. */
function SignInWithHarness({
  connector,
  harness,
  leave,
}: {
  connector: ConnectorDetail;
  harness: HarnessKind;
  leave: ReactNode;
}) {
  const needsClient = useNeedsClient(connector);
  if (needsClient === 'asking') return <LoadingLine>Asking the server how to sign in.</LoadingLine>;
  if (needsClient) {
    return (
      <>
        <Alert title="This server needs an OAuth application of your own">
          It lets no program register itself. Create an application at the provider, and enter it here.
        </Alert>
        <ClientForm
          mustEnter
          connector={connector}
          submitLabel="Continue"
          leave={leave}
          onSaved={() => undefined}
        />
      </>
    );
  }
  return (
    <Panel>
      <HarnessSignInForm {...{ connector, harness, leave }} onDone={() => undefined} />
    </Panel>
  );
}

/** The credential and the tools of a connector that exists. */
function LastSteps({ connector }: { connector: ConnectorDetail }) {
  const { slug } = useOrg();
  const { id, displayName, needsCredential, discovery, tools, auth, harnesses } = connector;
  const steps = stepsFor(auth);
  const done = discovery.refreshedAt !== null && discovery.problem === null;
  const open = (label: string, variant: 'default' | 'outline') => (
    <Button asChild variant={variant}>
      <Link to="/o/$orgSlug/settings/connectors/$connectorId" params={{ orgSlug: slug, connectorId: id }}>
        {label}
      </Link>
    </Button>
  );
  const [first] = harnesses ?? [];
  if (needsCredential && first) {
    return (
      <Step steps={steps} index={4} title={`Sign in to ${displayName}`}>
        <SignInWithHarness
          connector={connector}
          harness={first.harness}
          leave={open('Finish later', 'outline')}
        />
      </Step>
    );
  }
  if (needsCredential && auth === 'oauth' && canSetCredential(connector)) {
    return (
      <Step steps={steps} index={4} title={`Sign in to ${displayName}`}>
        <SignInStep connector={connector} leave={open('Finish later', 'outline')} />
      </Step>
    );
  }
  if (needsCredential && canSetCredential(connector)) {
    return (
      <Step steps={steps} index={4} title={`${credentialTitle(connector)} for ${displayName}`}>
        <CredentialFields
          connector={connector}
          submitLabel="Continue"
          leave={open('Finish later', 'outline')}
          onSaved={() => undefined}
        />
      </Step>
    );
  }
  if (!done) {
    return (
      <Step steps={steps} index={5} title={`Ask ${displayName} for its tools`}>
        <Panel>
          {auth === 'oauth' && !needsCredential && <Alert variant="success" title="You are signed in" />}
          <p className="text-sm text-muted-foreground">
            This connects to the server and reads the list of its tools. It calls none of them.
          </p>
          <RefreshTools connector={connector} prominent />
        </Panel>
        <SaveBar>{open('Finish later', 'outline')}</SaveBar>
      </Step>
    );
  }
  return (
    <Step steps={steps} index={steps.length} title={`${displayName} is ready`}>
      <Panel>
        <Alert variant="success" title={`It offers ${toolCount(tools.length)}`}>
          {DEFAULT_HINTS[connector.policy.defaultEffect]} Change that for each tool on the page of the
          connector.
        </Alert>
        {tools.length > 0 && (
          <ul aria-label="Tools" className="flex flex-wrap gap-2">
            {tools.map(({ name }) => (
              <li key={name}>
                <Badge variant="secondary" className="font-mono">
                  {name}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <SaveBar>{open('Open the connector', 'default')}</SaveBar>
    </Step>
  );
}
