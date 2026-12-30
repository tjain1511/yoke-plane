import {
  type CreatedApiToken,
  CreatePersonalToken,
  CreateServiceToken,
  ServiceRole,
  type TokenKind,
  type TokenScope,
} from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Card,
  CardContent,
  Checkbox,
  Field,
  Input,
  Label,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@yoke/ui';
import { useId, useState } from 'react';
import { errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import {
  type NewToken,
  type TokenPolicy,
  useCreateToken,
  useTokenPolicy,
} from '../../api/automation-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { OneTimeSecret } from './one-time-secret.tsx';
import {
  CONVERSATION_SCOPES,
  SCOPE_GROUPS,
  SCOPES,
  scopeProblem,
  suggestedLifetime,
  type TokenLimits,
  usableScopes,
} from './tokens.ts';
import { TokensOff } from './tokens-page.tsx';
import { PROBLEM_GROUP, useFocusProblem } from './use-focus-problem.ts';

const EVERY_PROJECT = 'all';

export function NewTokenPage() {
  const { kind = 'personal' } = useSearch({ from: '/o/$orgSlug/settings/automation/tokens/new' });
  const title = kind === 'personal' ? 'Create a personal token' : 'Create a service token';
  useDocumentTitle(title);
  const { slug, access, organization } = useOrg();
  const policy = useTokenPolicy(slug);
  if (kind === 'service' && !access.manageTokens) {
    return <NoPermission need="the admin role to create a service token" />;
  }
  return (
    <div className="max-w-3xl">
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/automation/tokens" params={{ orgSlug: slug }}>
            API tokens
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>{title}</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title={title}
        description={
          kind === 'personal'
            ? `It acts as you in ${organization.name}. When your role changes, so does what it can do.`
            : `It belongs to ${organization.name} and keeps working when you leave.`
        }
      />
      <Loaded query={policy} failure="The rules for tokens could not be loaded">
        {(rules) => (rules.enabled ? <TokenForm key={kind} kind={kind} policy={rules} /> : <TokensOff />)}
      </Loaded>
    </div>
  );
}

type FieldName = 'name' | 'role' | 'projectId' | 'expiresInDays' | 'scopes';
type Problems = Partial<Record<FieldName, string>>;
const FIELDS: readonly string[] = [
  'name',
  'role',
  'projectId',
  'expiresInDays',
  'scopes',
] satisfies FieldName[];
const isField = (name: string | undefined): name is FieldName => FIELDS.includes(name ?? '');

function TokenForm({ kind, policy: { maxLifetimeDays } }: { kind: TokenKind; policy: TokenPolicy }) {
  const { slug, organization } = useOrg();
  const navigate = useNavigate();
  const projects = useProjects(slug);
  const create = useCreateToken(slug);
  const [name, setName] = useState('');
  const [serviceRole, setServiceRole] = useState<ServiceRole>('member');
  const [projectId, setProjectId] = useState('');
  const [days, setDays] = useState(String(suggestedLifetime(maxLifetimeDays)));
  const [chosen, setChosen] = useState<readonly TokenScope[]>([]);
  const [problems, setProblems] = useState<Problems>({});
  const [attempt, setAttempt] = useState<Problems | null>(null);
  const form = useFocusProblem(attempt);
  // The only place that holds the token. It goes when the dialog closes.
  const [created, setCreated] = useState<CreatedApiToken | null>(null);

  const limits: TokenLimits = { role: kind === 'personal' ? organization.role : serviceRole, projectId };
  const scopes = usableScopes(chosen, limits);

  const correct = (field: FieldName) => {
    setProblems(({ [field]: _corrected, ...others }) => others);
  };

  const check = (): { ok: true; token: NewToken } | { ok: false; problems: Problems } => {
    const found: Problems = {};
    const lifetime = /^\d+$/.test(days.trim()) ? Number(days) : 0;
    const longest = maxLifetimeDays ?? 3650;
    if (name.trim() === '') found.name = 'Enter a name.';
    if (lifetime < 1 || lifetime > longest) {
      found.expiresInDays = `Enter a whole number from 1 to ${String(longest)}.`;
    }
    if (scopes.length === 0) found.scopes = 'Choose at least one.';
    if (Object.keys(found).length > 0) return { ok: false, problems: found };
    const input = { name, scopes, expiresInDays: lifetime, ...(projectId !== '' && { projectId }) };
    const parsed =
      kind === 'personal'
        ? CreatePersonalToken.safeParse({ ...input, organizationId: organization.id })
        : CreateServiceToken.safeParse({ ...input, role: serviceRole });
    if (!parsed.success) {
      return {
        ok: false,
        problems: Object.fromEntries(
          parsed.error.issues.flatMap(({ path, message }) => {
            const field = String(path[0]);
            return isField(field) ? [[field, sentence(message)]] : [];
          }),
        ),
      };
    }
    return { ok: true, token: { kind, input: parsed.data } as NewToken };
  };

  const submit = () => {
    const checked = check();
    setProblems(checked.ok ? {} : checked.problems);
    setAttempt(checked.ok ? null : checked.problems);
    if (!checked.ok) return;
    void create.run(checked.token, {
      onSuccess: setCreated,
      onError: (error) => {
        const found: Problems = Object.fromEntries(
          invalidFields(error).flatMap(({ path, message }) => {
            const [field] = path.split('.');
            return isField(field) ? [[field, sentence(message)]] : [];
          }),
        );
        // The longest lifetime can have changed since the page was opened.
        if (hasCode(error, 'not_allowed_by_policy') && error.details['limit'] !== undefined) {
          found.expiresInDays = sentence(errorMessage(error));
        }
        setProblems(found);
        setAttempt(found);
      },
    });
  };

  return (
    <>
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!create.isPending) submit();
        }}
      >
        <Card>
          <CardContent className="grid grid-cols-1 gap-6">
            <Field
              label="Name"
              required
              hint="Say what uses it, so that you know later which one to revoke."
              error={problems.name}
            >
              <Input
                autoComplete="off"
                maxLength={120}
                placeholder={kind === 'personal' ? 'My laptop' : 'Build server'}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  correct('name');
                }}
              />
            </Field>
            {kind === 'service' && (
              <Field label="Role" error={problems.role}>
                <RadioGroup
                  value={serviceRole}
                  onValueChange={(value) => {
                    setServiceRole(value as ServiceRole);
                    correct('scopes');
                  }}
                >
                  <RadioGroupItem value="viewer" label="Viewer" description="Can only read." />
                  <RadioGroupItem
                    value="member"
                    label="Member"
                    description="Can run sessions of its own. Right for most programs."
                  />
                  <RadioGroupItem
                    value="admin"
                    label="Admin"
                    description="Can also read everybody’s sessions, usage and the audit log. Never manages anything."
                  />
                </RadioGroup>
              </Field>
            )}
            <Field
              label="Project"
              error={problems.projectId}
              hint={
                projects.isError
                  ? 'The projects could not be loaded, so the token cannot be limited to one now.'
                  : 'Limit it to one project when it needs no other.'
              }
            >
              <Select
                value={projectId === '' ? EVERY_PROJECT : projectId}
                onValueChange={(value) => {
                  setProjectId(value === EVERY_PROJECT ? '' : value);
                  correct('projectId');
                  correct('scopes');
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={EVERY_PROJECT}>All projects</SelectItem>
                  {projects.data?.items.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              label="Expires after (days)"
              required
              error={problems.expiresInDays}
              hint={
                maxLifetimeDays === null
                  ? 'The organization can limit this.'
                  : `At most ${String(maxLifetimeDays)}, as the organization decided.`
              }
            >
              <Input
                inputMode="numeric"
                autoComplete="off"
                className="sm:max-w-32"
                value={days}
                onChange={(event) => {
                  setDays(event.target.value);
                  correct('expiresInDays');
                }}
              />
            </Field>
            <ScopePicker
              limits={limits}
              selected={scopes}
              error={problems.scopes}
              onChange={(next) => {
                setChosen(next);
                correct('scopes');
              }}
            />
            {create.error !== null && Object.keys(problems).length === 0 && (
              <Alert variant="destructive" title="The token was not created">
                {sentence(errorMessage(create.error))}
              </Alert>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button asChild variant="outline">
                <Link to="/o/$orgSlug/settings/automation/tokens" params={{ orgSlug: slug }}>
                  Cancel
                </Link>
              </Button>
              <Button type="submit" loading={create.isPending}>
                Create token
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>
      {created && (
        <OneTimeSecret
          title={`${created.name} is ready`}
          description="Programs send this token with every request."
          values={[{ label: 'API token', value: created.token }]}
          whenLost="If you lose it, revoke this token and create another one."
          onClose={() => {
            setCreated(null);
            void navigate({
              to: '/o/$orgSlug/settings/automation/tokens',
              params: { orgSlug: slug },
              replace: true,
            });
          }}
        />
      )}
    </>
  );
}

interface ScopePickerProps {
  limits: TokenLimits;
  selected: readonly TokenScope[];
  error: string | undefined;
  onChange: (selected: TokenScope[]) => void;
}

function ScopePicker({ limits, selected, error, onChange }: ScopePickerProps) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-hint`}
      className="grid gap-4"
      {...(error !== undefined && { [PROBLEM_GROUP]: '', tabIndex: -1 })}
    >
      <div className="grid gap-1.5">
        <p id={`${id}-title`} className="text-sm leading-none font-medium">
          What it may do
          <span aria-hidden className="ml-0.5 text-destructive">
            *
          </span>
        </p>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          Choose as little as possible. A token never does more than its role allows, and it can never manage
          members, credentials or other tokens.
        </p>
        <Button
          variant="link"
          size="sm"
          className="h-auto justify-self-start px-0"
          onClick={() => {
            onChange(usableScopes(CONVERSATION_SCOPES, limits));
          }}
        >
          Choose what it takes to run sessions
        </Button>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      {SCOPE_GROUPS.map(({ title, scopes }) => (
        <fieldset key={title} className="grid gap-3 rounded-lg border border-border p-4">
          <legend className="px-1 text-xs font-medium text-muted-foreground">{title}</legend>
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {scopes.map((scope) => (
              <ScopeChoice
                key={scope}
                scope={scope}
                problem={scopeProblem(scope, limits)}
                checked={selected.includes(scope)}
                onCheckedChange={(checked) => {
                  onChange(checked ? [...selected, scope] : selected.filter((item) => item !== scope));
                }}
              />
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function ScopeChoice({
  scope,
  problem,
  checked,
  onCheckedChange,
}: {
  scope: TokenScope;
  problem: string | null;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  const { label, description } = SCOPES[scope];
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        aria-describedby={`${id}-hint`}
        checked={checked}
        disabled={problem !== null}
        onCheckedChange={(next) => {
          onCheckedChange(next === true);
        }}
      />
      <div className="grid min-w-0 gap-1 pt-px">
        <Label htmlFor={id}>{label}</Label>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {description} <code className="font-mono">{scope}</code>
          {problem && <span className="font-medium"> ({problem})</span>}
        </p>
      </div>
    </div>
  );
}
