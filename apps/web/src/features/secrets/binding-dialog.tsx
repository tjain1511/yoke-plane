import type { SecretSourceView } from '@yoke/contracts';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  IconButton,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@yoke/ui';
import { Plus, X } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useProjects } from '../../api/queries.ts';
import { useCreateSecretBinding } from '../../api/secrets-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useFocusProblem } from '../automation/use-focus-problem.ts';
import { useOrg } from '../shell/org-context.ts';
import {
  type BindingProblems,
  type BindingValues,
  checkBinding,
  newBinding,
  rowOf,
  type VariableRow,
} from './binding-values.ts';
import { deliveryText, fieldsOf, SOURCE_NAMES } from './secrets.ts';

const EVERY_PROJECT = 'all';
const NO_PROBLEMS: BindingProblems = { rows: {} };

export interface BindingDialogProps {
  /** With a single one there is nothing to choose. */
  sources: SecretSourceView[];
  onClose: () => void;
}

/** Decides which sessions get the values of a source, and under which names. Open while rendered. */
export function BindingDialog({ sources, onClose }: BindingDialogProps) {
  const isNetwork = sources.length === 1 && sources[0]?.config.kind === 'vpn_wireguard';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isNetwork ? 'Let machines join' : 'Give sessions a secret'}</DialogTitle>
          <DialogDescription>
            {isNetwork
              ? 'Everybody who runs a session with it reaches what the network lets its machine reach. Machines join when they start or wake.'
              : sources.every(({ scope }) => scope === 'personal')
                ? 'Programs in your sessions can read the value. It counts from the next turn on.'
                : 'Everybody who runs a session with it can read the value. It counts from the next turn on.'}
          </DialogDescription>
        </DialogHeader>
        <BindingForm sources={sources} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function BindingForm({ sources, onClose }: BindingDialogProps) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const create = useCreateSecretBinding(slug);
  const [values, setValues] = useState(() => newBinding(sources.length === 1 ? sources[0] : undefined));
  const [problems, setProblems] = useState(NO_PROBLEMS);
  const [attempt, setAttempt] = useState<unknown>(null);
  const form = useFocusProblem(attempt ?? create.error);
  const source = sources.find(({ id }) => id === values.sourceId);
  const kind = source?.config.kind;
  const personal = source?.scope === 'personal';

  // The conflict names the variable that another source of the same rank sets already.
  const conflict = hasCode(create.error, 'conflict') ? errorMessage(create.error) : null;
  const conflictRow = conflict === null ? undefined : rowOf(values.rows, conflict);
  const shown: BindingProblems =
    conflict !== null && conflictRow
      ? {
          ...problems,
          rows: { ...problems.rows, [conflictRow.id]: { variable: sentence(conflict) } },
        }
      : problems;

  const change = (next: Partial<BindingValues>) => {
    setValues((current) => ({ ...current, ...next }));
    setProblems(NO_PROBLEMS);
    create.reset();
  };
  const submit = () => {
    const checked = checkBinding(values);
    setProblems(checked.ok ? NO_PROBLEMS : checked.problems);
    setAttempt(checked.ok ? null : checked);
    if (!checked.ok) return;
    create.mutate(checked.input, {
      onSuccess: ({ delivery }) => {
        toast({
          variant: 'success',
          title: 'Sessions get it from now on',
          description: deliveryText(delivery),
        });
        onClose();
      },
    });
  };

  return (
    <form
      ref={form}
      noValidate
      className="grid grid-cols-1 gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!create.isPending) submit();
      }}
    >
      {sources.length > 1 && (
        <Field label="Source" required error={shown.sourceId}>
          <Select
            value={values.sourceId}
            onValueChange={(id) => {
              setAttempt(null);
              change({
                ...newBinding(sources.find((item) => item.id === id)),
                mode: values.mode,
              });
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Choose a source" />
            </SelectTrigger>
            <SelectContent>
              {sources.map(({ id, name, config }) => (
                <SelectItem key={id} value={id}>
                  {name} ({SOURCE_NAMES[config.kind]})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      <Field label="Sessions of" hint={source?.projectId != null && 'The source belongs to this project.'}>
        <Select
          value={values.projectId === '' ? EVERY_PROJECT : values.projectId}
          disabled={source?.projectId != null}
          onValueChange={(id) => {
            change({ projectId: id === EVERY_PROJECT ? '' : id });
          }}
        >
          <SelectTrigger>
            <SelectValue placeholder="…" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={EVERY_PROJECT}>Every project</SelectItem>
            {(projects.data?.items ?? []).map(({ id, name }) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field label="Which of them">
        <RadioGroup
          value={values.mode}
          onValueChange={(mode) => {
            change({ mode: mode as BindingValues['mode'] });
          }}
        >
          <RadioGroupItem
            value="always"
            label={personal ? 'All of mine' : 'All'}
            description="They get it without being asked."
          />
          <RadioGroupItem
            value="optional"
            label="Those that choose it"
            description={
              personal
                ? 'You choose it for a session. What administrators set for the same variable still wins.'
                : 'Members choose it for a session. Then it wins over one for all.'
            }
          />
        </RadioGroup>
      </Field>
      {kind === 'aws_role' && (
        <Field label="How">
          <RadioGroup
            value={values.delivery}
            onValueChange={(delivery) => {
              change({ delivery: delivery as BindingValues['delivery'] });
            }}
          >
            <RadioGroupItem
              value="environment"
              label="As environment variables"
              description="They stop working after the time set in the source, even in the middle of a turn."
            />
            <RadioGroupItem
              value="aws_container"
              label="Fetched by AWS programs"
              description="AWS SDKs and the AWS CLI ask the machine for new keys whenever they need them."
            />
          </RadioGroup>
        </Field>
      )}
      {source?.config.kind === 'vault' && (
        <Field label="How">
          <RadioGroup
            value={values.delivery}
            onValueChange={(delivery) => {
              change({ delivery: delivery as BindingValues['delivery'] });
            }}
          >
            {source.config.engine !== 'none' && (
              <RadioGroupItem
                value="environment"
                label="What it reads, as environment variables"
                description="The session never gets to Vault itself."
              />
            )}
            <RadioGroupItem
              value="vault_token"
              label="A token for Vault"
              description="As VAULT_ADDR, VAULT_TOKEN, VAULT_NAMESPACE and VAULT_CACERT_BYTES. It is revoked when the turn ends."
            />
          </RadioGroup>
        </Field>
      )}
      {kind === 'vpn_wireguard' && (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={values.required}
            onCheckedChange={(checked) => {
              change({ required: checked === true });
            }}
          />
          <span className="grid gap-1">
            Do not run turns without it
            <span className="text-xs text-muted-foreground">
              Otherwise a session goes on when its machine cannot join, and shows why.
            </span>
          </span>
        </label>
      )}
      {kind !== undefined && values.delivery === 'environment' && (
        <Variables
          rows={values.rows}
          fields={fieldsOf(kind)}
          problems={shown.rows}
          onChange={(rows) => {
            change({ rows });
          }}
        />
      )}
      {create.error !== null && !conflictRow && (
        <Alert variant="destructive" title="Sessions do not get it">
          {sentence(errorMessage(create.error))}
        </Alert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={create.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

function Variables({
  rows,
  fields,
  problems,
  onChange,
}: {
  rows: VariableRow[];
  /** Null when only the source knows them. */
  fields: readonly string[] | null;
  problems: BindingProblems['rows'];
  onChange: (rows: VariableRow[]) => void;
}) {
  const titleId = useId();
  const single = fields?.length === 1;
  const edit = (id: number, next: Partial<VariableRow>) => {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...next } : row)));
  };
  const variable = (row: VariableRow, label: string, hint?: ReactNode) => (
    <Field label={label} required hint={hint} error={problems[row.id]?.variable}>
      <Input
        autoComplete="off"
        spellCheck={false}
        className="font-mono"
        value={row.variable}
        onChange={(event) => {
          edit(row.id, { variable: event.target.value });
        }}
      />
    </Field>
  );
  const [only] = rows;
  if (single && rows.length === 1 && only) return variable(only, 'Variable', 'For example DEPLOY_TOKEN.');
  return (
    <div role="group" aria-labelledby={titleId} className="grid grid-cols-1 gap-3">
      <div className="grid gap-1">
        <p id={titleId} className="text-sm leading-none font-medium">
          Variables
        </p>
        <p className="text-xs text-muted-foreground">
          {fields === null
            ? 'The name in the session, and the field of the secret in Vault that fills it.'
            : 'The names in the session. The usual ones are what AWS programs look for.'}
        </p>
      </div>
      {rows.map((row, index) => (
        <div key={row.id} className="flex items-start gap-2 rounded-lg border border-border p-3">
          <div className="grid min-w-0 flex-1 grid-cols-1 gap-3">
            {variable(row, `Variable ${String(index + 1)}`)}
            <Field label={`Field ${String(index + 1)}`} required error={problems[row.id]?.field}>
              {fields === null ? (
                <Input
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                  value={row.field}
                  onChange={(event) => {
                    edit(row.id, { field: event.target.value });
                  }}
                />
              ) : (
                <Select
                  value={row.field}
                  onValueChange={(field) => {
                    edit(row.id, { field });
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {fields.map((field) => (
                      <SelectItem key={field} value={field}>
                        {field}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          </div>
          <IconButton
            label={`Remove variable ${String(index + 1)}`}
            className="size-7 shrink-0"
            disabled={rows.length === 1}
            onClick={() => {
              onChange(rows.filter(({ id }) => id !== row.id));
            }}
          >
            <X aria-hidden />
          </IconButton>
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        disabled={rows.length >= 50}
        onClick={() => {
          const id = Math.max(-1, ...rows.map((row) => row.id)) + 1;
          onChange([...rows, { id, variable: '', field: fields?.[0] ?? '' }]);
        }}
      >
        <Plus aria-hidden />
        Add variable
      </Button>
    </div>
  );
}
