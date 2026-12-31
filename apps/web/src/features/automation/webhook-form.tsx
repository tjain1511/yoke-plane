import type { HarnessKind, HarnessView, SignatureScheme, WebhookMode } from '@yoke/contracts';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeBlock,
  Field,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '@yoke/ui';
import { type ReactNode, useId, useState } from 'react';
import { errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import { useAccountPools } from '../../api/automation-queries.ts';
import { useGitHosts } from '../../api/git-queries.ts';
import { useConnectors, useHarnesses, useProjects, useProviderProfiles } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { choiceOf, ConnectorChoices } from '../connectors/connector-choices.tsx';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { providerProblem, providerTitle } from '../providers/providers.ts';
import { RepositoryPicker } from '../git/repository-picker.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { accountCount, poolChoice } from './account-pools.ts';
import { conversationKey, previewMessage, readSample, templateProblem } from './payload-template.ts';
import {
  checkWebhook,
  type CheckedWebhook,
  fieldOf,
  type WebhookField,
  type WebhookProblems,
  type WebhookValues,
} from './webhook-values.ts';
import { useFocusProblem } from './use-focus-problem.ts';
import { DEFAULT_DELIVERY_HEADERS, MODE_NAMES, SCHEME_NAMES } from './webhooks.ts';

const SAMPLE = `{
  "issue": {
    "number": 7,
    "title": "It is broken"
  }
}`;
const DEFAULT_PROVIDER = 'default';

export interface WebhookFormProps {
  initial: WebhookValues;
  /** The project, the harness and the signature stay as they are once there is a webhook. */
  exists: boolean;
  submitLabel: string;
  isPending: boolean;
  /** Of the last attempt. */
  error: unknown;
  failure: string;
  cancel: ReactNode;
  onSubmit: (input: Extract<CheckedWebhook, { ok: true }>['input']) => void;
}

export function WebhookForm(props: WebhookFormProps) {
  const { slug } = useOrg();
  const harnesses = useHarnesses(slug);
  return (
    <Loaded query={harnesses} failure="What a webhook can start could not be loaded">
      {({ items }) => <Fields {...props} harnesses={items} />}
    </Loaded>
  );
}

function refusedFields(error: unknown): WebhookProblems {
  if (hasCode(error, 'git_account_required')) return { repository: sentence(errorMessage(error)) };
  if (hasCode(error, 'harness_account_required')) return { account: sentence(errorMessage(error)) };
  return Object.fromEntries(
    invalidFields(error).flatMap(({ path, message }) => {
      const field = fieldOf(path);
      return field ? [[field, sentence(message)]] : [];
    }),
  );
}

function Fields({
  initial,
  exists,
  submitLabel,
  isPending,
  error,
  failure,
  cancel,
  onSubmit,
  harnesses,
}: WebhookFormProps & { harnesses: HarnessView[] }) {
  const [values, setValues] = useState(initial);
  const [found, setFound] = useState<WebhookProblems>({});
  /** Fields that were changed since the API answered, so that its words do not stay. */
  const [changed, setChanged] = useState<ReadonlySet<WebhookField>>(new Set());
  const [attempt, setAttempt] = useState<unknown>(null);
  const form = useFocusProblem(attempt ?? error);
  const refused = refusedFields(error);
  const problems: WebhookProblems = {
    ...Object.fromEntries(Object.entries(refused).filter(([field]) => !changed.has(field as WebhookField))),
    ...found,
  };
  const harness = harnesses.find(({ kind }) => kind === values.harness);

  const change = (next: Partial<WebhookValues>) => {
    setValues((current) => ({ ...current, ...next }));
    setChanged((current) => new Set([...current, ...(Object.keys(next) as WebhookField[])]));
    setFound((current) => Object.fromEntries(Object.entries(current).filter(([field]) => !(field in next))));
  };
  const submit = () => {
    const checked = checkWebhook(values, { needsAccount: harness?.requiresAccount ?? false });
    setFound(checked.ok ? {} : checked.problems);
    setAttempt(checked.ok ? null : checked);
    if (!checked.ok) return;
    setChanged(new Set());
    onSubmit(checked.input);
  };

  const section = { values, problems, onChange: change };
  return (
    <form
      ref={form}
      noValidate
      className="grid grid-cols-1 gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isPending) submit();
      }}
    >
      <Section title="What it starts" description="Every delivery becomes a message to an agent.">
        <TargetFields {...section} exists={exists} harnesses={harnesses} />
      </Section>
      <Section
        title="Message"
        description="What the agent is told. Values of the payload go where the braces are."
      >
        <MessageFields {...section} />
      </Section>
      <Section title="What it can reach" description="The repository and connectors that these sessions get.">
        <RepositoryFields {...section} />
        <ConnectorFields {...section} />
      </Section>
      <Section title="Receiving" description="How deliveries are checked and counted.">
        <ReceivingFields {...section} exists={exists} />
      </Section>
      {error !== null && Object.keys(refused).length === 0 && (
        <Alert variant="destructive" title={failure}>
          {sentence(errorMessage(error))}
        </Alert>
      )}
      {Object.keys(found).length > 0 && (
        <p role="alert" className="text-sm text-destructive sm:text-right">
          Some fields need another look.
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {cancel}
        <Button type="submit" loading={isPending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-5">{children}</CardContent>
    </Card>
  );
}

interface FieldsProps {
  values: WebhookValues;
  problems: WebhookProblems;
  onChange: (change: Partial<WebhookValues>) => void;
}

function TargetFields({
  values,
  problems,
  onChange,
  exists,
  harnesses,
}: FieldsProps & { exists: boolean; harnesses: HarnessView[] }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const providers = useProviderProfiles(slug);
  const { name, projectId, harness: kind, account, providerProfileId } = values;
  const harness = harnesses.find((item) => item.kind === kind);
  return (
    <>
      <Field label="Name" required error={problems.name}>
        <Input
          autoComplete="off"
          maxLength={120}
          placeholder="New issues"
          value={name}
          onChange={(event) => {
            onChange({ name: event.target.value });
          }}
        />
      </Field>
      <div className="grid items-start gap-5 sm:grid-cols-2">
        <Field
          label="Project"
          required={!exists}
          error={problems.projectId}
          hint={
            exists
              ? 'Cannot be changed later.'
              : projects.isError
                ? 'The projects could not be loaded. Open this page again.'
                : undefined
          }
        >
          <Select
            value={projectId}
            disabled={exists}
            onValueChange={(value) => {
              onChange({ projectId: value });
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Choose a project" />
            </SelectTrigger>
            <SelectContent>
              {projects.data?.items.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field
          label="Harness"
          required={!exists}
          error={problems.harness}
          hint={exists ? 'Cannot be changed later.' : undefined}
        >
          <Select
            value={kind}
            disabled={exists}
            onValueChange={(value) => {
              onChange({ harness: value as HarnessKind, account: '' });
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Choose a harness" />
            </SelectTrigger>
            <SelectContent>
              {harnesses.map((item) => (
                <SelectItem key={item.kind} value={item.kind} disabled={!item.enabled}>
                  {HARNESS_NAMES[item.kind]}
                  {!item.enabled && ' (not enabled on this installation)'}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {harness?.requiresAccount && (
          <AccountField
            harness={harness}
            value={account}
            error={problems.account}
            onChange={(next) => {
              onChange({ account: next });
            }}
          />
        )}
        <Field
          label="Compute provider"
          error={problems.providerProfileId}
          hint={providers.isError ? 'The providers could not be loaded.' : undefined}
        >
          <Select
            value={providerProfileId === '' ? DEFAULT_PROVIDER : providerProfileId}
            onValueChange={(value) => {
              onChange({ providerProfileId: value === DEFAULT_PROVIDER ? '' : value });
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_PROVIDER}>The default one</SelectItem>
              {providers.data?.items
                .filter(({ id, disabled }) => !disabled || id === providerProfileId)
                .map((profile) => {
                  const problem = kind === '' ? null : providerProblem(profile, kind);
                  return (
                    <SelectItem key={profile.id} value={profile.id} disabled={problem !== null}>
                      {providerTitle(profile)}
                      {problem && ` (${problem})`}
                    </SelectItem>
                  );
                })}
            </SelectContent>
          </Select>
        </Field>
      </div>
    </>
  );
}

/** Nobody is there when a delivery arrives, so personal accounts are not offered. */
function AccountField({
  harness: { kind, accounts },
  value,
  error,
  onChange,
}: {
  harness: HarnessView;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const { slug } = useOrg();
  const pools = useAccountPools(slug);
  const shared = accounts.filter(({ scope }) => scope === 'organization');
  const fitting = pools.data?.items.filter((pool) => pool.harness === kind) ?? [];
  const nothing = shared.length + fitting.length === 0;
  return (
    <Field
      label="Harness account or pool"
      required
      error={error}
      hint={
        pools.isError
          ? 'The pools could not be loaded.'
          : nothing && !pools.isPending
            ? `Add a shared ${HARNESS_NAMES[kind]} account first. Personal ones cannot be used here.`
            : 'Only shared ones: nobody is signed in when a delivery arrives.'
      }
    >
      <Select value={value} disabled={nothing} onValueChange={onChange}>
        <SelectTrigger>
          <SelectValue placeholder={nothing ? 'There is none' : 'Choose one'} />
        </SelectTrigger>
        <SelectContent>
          {shared.length > 0 && (
            <SelectGroup>
              <SelectLabel>Accounts</SelectLabel>
              {shared.map(({ id, label }) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          )}
          {fitting.length > 0 && (
            <SelectGroup>
              <SelectLabel>Pools</SelectLabel>
              {fitting.map((pool) => (
                <SelectItem key={pool.id} value={poolChoice(pool.id)}>
                  {pool.name} ({accountCount(pool.accounts.length)})
                </SelectItem>
              ))}
            </SelectGroup>
          )}
        </SelectContent>
      </Select>
    </Field>
  );
}

function MessageFields({ values, problems, onChange }: FieldsProps) {
  const [sample, setSample] = useState(SAMPLE);
  const { promptTemplate, mode, conversationKeyPath } = values;
  const read = readSample(sample);
  const byKey = mode === 'message_to_session_by_key';
  const key = read.ok && byKey ? conversationKey(read.payload, conversationKeyPath.trim()) : null;
  return (
    <>
      <Field
        label="Message template"
        required
        error={problems.promptTemplate}
        hint="{{issue.title}} stands for a value of the payload, {{items.0.id}} for one in a list."
      >
        <Textarea
          autoGrow
          rows={4}
          maxLength={20_000}
          spellCheck={false}
          className="max-h-96 font-mono"
          placeholder="Look into issue {{issue.number}}: {{issue.title}}"
          value={promptTemplate}
          onChange={(event) => {
            onChange({ promptTemplate: event.target.value });
          }}
        />
      </Field>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Field
          label="Sample payload"
          hint="Paste one of the other system. It is only used for the preview and is not saved."
          error={read.ok ? undefined : read.problem}
        >
          <Textarea
            rows={8}
            spellCheck={false}
            className="font-mono text-xs"
            value={sample}
            onChange={(event) => {
              setSample(event.target.value);
            }}
          />
        </Field>
        <MessagePreview template={promptTemplate} payload={read.ok ? read.payload : null} />
      </div>
      <Field label="Sessions" error={problems.mode}>
        <RadioGroup
          value={mode}
          onValueChange={(value) => {
            onChange({ mode: value as WebhookMode });
          }}
        >
          <RadioGroupItem
            value="new_session"
            label={MODE_NAMES.new_session}
            description="Right when deliveries have nothing to do with each other."
          />
          <RadioGroupItem
            value="message_to_session_by_key"
            label={MODE_NAMES.message_to_session_by_key}
            description="Deliveries with the same value, such as the number of an issue, continue one session until it ends."
          />
        </RadioGroup>
      </Field>
      {byKey && (
        <Field
          label="Path of the key"
          required
          error={problems.conversationKeyPath}
          hint={
            conversationKeyPath.trim() === '' || !read.ok
              ? 'Names separated by dots, for example issue.number.'
              : key === null
                ? 'The sample has no text or number there. Such a delivery is refused.'
                : `In the sample the key is “${key}”.`
          }
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            className="font-mono sm:max-w-80"
            value={conversationKeyPath}
            onChange={(event) => {
              onChange({ conversationKeyPath: event.target.value });
            }}
          />
        </Field>
      )}
    </>
  );
}

function MessagePreview({ template, payload }: { template: string; payload: object | null }) {
  const id = useId();
  const usable = template.trim() !== '' && templateProblem(template) === null && payload !== null;
  const preview = usable ? previewMessage(template, payload) : null;
  return (
    <div role="group" aria-labelledby={id} className="grid grid-cols-1 content-start gap-2">
      <p id={id} className="text-sm leading-none font-medium">
        Preview
      </p>
      {preview ? (
        <>
          <CodeBlock title="Message to the agent" code={preview.message} wrap className="max-h-64" />
          {/* Not an alert: it changes with every key. */}
          <div role="status" className="grid gap-1 text-xs text-muted-foreground">
            {preview.missing.length > 0 && (
              <p>
                Not in the sample, so left empty:{' '}
                <span className="font-mono wrap-anywhere">{preview.missing.join(', ')}</span>
              </p>
            )}
            {preview.shortened.length > 0 && (
              <p>
                Cut after 10,000 characters:{' '}
                <span className="font-mono wrap-anywhere">{preview.shortened.join(', ')}</span>
              </p>
            )}
            {preview.problem && <p className="text-destructive">{preview.problem}</p>}
          </div>
        </>
      ) : (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
          {template.trim() === ''
            ? 'Write a template to see the message.'
            : 'The preview comes back when the template and the sample are valid.'}
        </p>
      )}
    </div>
  );
}

function RepositoryFields({ values: { repository }, problems, onChange }: FieldsProps) {
  const { slug, access } = useOrg();
  const hosts = useGitHosts(slug, { enabled: access.useGitAccounts });
  if (repository === null && !hosts.data?.items.some(({ enabled }) => enabled)) return null;
  return (
    <div role="group" aria-label="Repository" className="grid justify-items-start gap-2">
      <p className="text-sm leading-none font-medium">Repository</p>
      <RepositoryPicker
        value={repository}
        onChange={(chosen) => {
          onChange({ repository: chosen });
        }}
        className="h-9 max-w-full border border-input px-3 text-foreground shadow-xs"
      />
      <p className="text-xs text-muted-foreground">
        Optional. Every session clones it with the git account of whoever made this webhook.
      </p>
      {problems.repository && (
        <p role="alert" className="text-xs text-destructive">
          {problems.repository}
        </p>
      )}
    </div>
  );
}

function ConnectorFields({ values: { connectorIds }, problems, onChange }: FieldsProps) {
  const { slug } = useOrg();
  const connectors = useConnectors(slug);
  return (
    <>
      <Alert variant="warning" title="The text of a payload comes from outside">
        Whoever can write an issue or a comment there can write to this agent, and may try to give it orders.
        Choose only the connectors that the task needs.
      </Alert>
      <Loaded query={connectors} failure="The connectors could not be loaded" headingAs="h3">
        {({ items }) =>
          items.every(({ plugin }) => plugin !== null) ? (
            <p className="text-sm text-muted-foreground">There are none yet. The agent works without.</p>
          ) : (
            <ConnectorChoices
              label="Connectors"
              choices={items.filter(({ plugin }) => plugin === null).map(choiceOf)}
              selected={connectorIds}
              onChange={(selected) => {
                onChange({ connectorIds: selected });
              }}
            />
          )
        }
      </Loaded>
      {problems.connectorIds && (
        <p role="alert" className="text-xs text-destructive">
          {problems.connectorIds}
        </p>
      )}
    </>
  );
}

function ReceivingFields({ values, problems, onChange, exists }: FieldsProps & { exists: boolean }) {
  const { signatureScheme, deliveryIdHeader, storePayloadExcerpt, rateLimitPerMinute } = values;
  return (
    <>
      {exists ? (
        <p className="text-sm text-muted-foreground">
          Signed with the {SCHEME_NAMES[signatureScheme]}. That cannot be changed later.
        </p>
      ) : (
        <Field label="Signature" error={problems.signatureScheme}>
          <RadioGroup
            value={signatureScheme}
            onValueChange={(value) => {
              onChange({ signatureScheme: value as SignatureScheme });
            }}
          >
            <RadioGroupItem
              value="yoke_v1"
              label={SCHEME_NAMES.yoke_v1}
              description="For systems of your own. It covers the time, so an old delivery cannot be sent again."
            />
            <RadioGroupItem
              value="github"
              label={SCHEME_NAMES.github}
              description="For webhooks of GitHub, and systems that sign like it (X-Hub-Signature-256)."
            />
          </RadioGroup>
        </Field>
      )}
      <div className="grid items-start gap-5 sm:grid-cols-2">
        <Field
          label="Header with the delivery ID"
          error={problems.deliveryIdHeader}
          hint="Tells a repeat from a new delivery. Without it in a request, the content does."
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            placeholder={DEFAULT_DELIVERY_HEADERS[signatureScheme]}
            value={deliveryIdHeader}
            onChange={(event) => {
              onChange({ deliveryIdHeader: event.target.value });
            }}
          />
        </Field>
        <Field
          label="Deliveries per minute"
          required
          error={problems.rateLimitPerMinute}
          hint="More than that are refused, and can be sent again later."
        >
          <Input
            inputMode="numeric"
            autoComplete="off"
            value={rateLimitPerMinute}
            onChange={(event) => {
              onChange({ rateLimitPerMinute: event.target.value });
            }}
          />
        </Field>
      </div>
      <Field
        layout="inline"
        label="Keep the start of each payload"
        hint="The first 2,000 characters, to find out why something went wrong. What looks like a credential is removed. Otherwise only a hash is kept."
        error={problems.storePayloadExcerpt}
      >
        <Switch
          checked={storePayloadExcerpt}
          onCheckedChange={(checked) => {
            onChange({ storePayloadExcerpt: checked });
          }}
        />
      </Field>
    </>
  );
}
