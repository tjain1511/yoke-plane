import type { PublicEventType } from '@yoke/contracts';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Checkbox,
  Field,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@yoke/ui';
import { type ReactNode, useId, useState } from 'react';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { useProjects } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';
import {
  type CheckedSubscription,
  checkSubscription,
  EVENT_TYPES,
  subscriptionField,
  type SubscriptionField,
  type SubscriptionProblems,
  type SubscriptionValues,
} from './events.ts';
import { PROBLEM_GROUP, useFocusProblem } from './use-focus-problem.ts';

const EVERY_PROJECT = 'all';

export interface EventSubscriptionFormProps {
  initial: SubscriptionValues;
  submitLabel: string;
  isPending: boolean;
  /** Of the last attempt. */
  error: unknown;
  failure: string;
  cancel: ReactNode;
  onSubmit: (input: Extract<CheckedSubscription, { ok: true }>['input']) => void;
}

const refusedFields = (error: unknown): SubscriptionProblems =>
  Object.fromEntries(
    invalidFields(error).flatMap(({ path, message }) => {
      const field = subscriptionField(path);
      return field ? [[field, sentence(message)]] : [];
    }),
  );

export function EventSubscriptionForm({
  initial,
  submitLabel,
  isPending,
  error,
  failure,
  cancel,
  onSubmit,
}: EventSubscriptionFormProps) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const [values, setValues] = useState(initial);
  const [found, setFound] = useState<SubscriptionProblems>({});
  /** Fields that were changed since the API answered, so that its words do not stay. */
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  const [attempt, setAttempt] = useState<unknown>(null);
  const form = useFocusProblem(attempt ?? error);
  const refused = refusedFields(error);
  const problems: SubscriptionProblems = {
    ...Object.fromEntries(Object.entries(refused).filter(([field]) => !changed.has(field))),
    ...found,
  };

  const change = <F extends SubscriptionField>(field: F, value: SubscriptionValues[F]) => {
    setValues((current) => ({ ...current, [field]: value }));
    setChanged((current) => new Set([...current, field]));
    setFound(({ [field]: _corrected, ...others }) => others);
  };
  const submit = () => {
    const checked = checkSubscription(values);
    setFound(checked.ok ? {} : checked.problems);
    setAttempt(checked.ok ? null : checked);
    if (!checked.ok) return;
    setChanged(new Set());
    onSubmit(checked.input);
  };

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!isPending) submit();
      }}
    >
      <Card>
        <CardContent className="grid grid-cols-1 gap-6">
          <Field label="Name" required error={problems.name}>
            <Input
              autoComplete="off"
              maxLength={120}
              placeholder="Team chat"
              value={values.name}
              onChange={(event) => {
                change('name', event.target.value);
              }}
            />
          </Field>
          <Field
            label="URL"
            required
            hint="Where events are sent. It must start with https:// and be reachable from the internet."
            error={problems.url}
          >
            <Input
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://example.com/yoke"
              value={values.url}
              onChange={(event) => {
                change('url', event.target.value);
              }}
            />
          </Field>
          <EventTypes
            selected={values.eventTypes}
            error={problems.eventTypes}
            onChange={(eventTypes) => {
              change('eventTypes', eventTypes);
            }}
          />
          <Field
            label="Project"
            error={problems.projectId}
            hint={projects.isError ? 'The projects could not be loaded.' : undefined}
          >
            <Select
              value={values.projectId === '' ? EVERY_PROJECT : values.projectId}
              onValueChange={(value) => {
                change('projectId', value === EVERY_PROJECT ? '' : value);
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERY_PROJECT}>All projects</SelectItem>
                {projects.data?.items.map(({ id, name }) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field
            layout="inline"
            label="Include content"
            hint="Adds the agent’s last message, why a turn failed, and the arguments of a call that needs approval. Otherwise events have only IDs and statuses."
            error={problems.includeContent}
          >
            <Switch
              checked={values.includeContent}
              onCheckedChange={(checked) => {
                change('includeContent', checked);
              }}
            />
          </Field>
          {values.includeContent && (
            <Alert variant="warning" title="Parts of conversations leave this installation">
              Whoever runs the receiver can read them.
            </Alert>
          )}
          {error !== null && Object.keys(refused).length === 0 && (
            <Alert variant="destructive" title={failure}>
              {sentence(errorMessage(error))}
            </Alert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {cancel}
            <Button type="submit" loading={isPending}>
              {submitLabel}
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}

function EventTypes({
  selected,
  error,
  onChange,
}: {
  selected: PublicEventType[];
  error: string | undefined;
  onChange: (selected: PublicEventType[]) => void;
}) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      className="grid gap-3"
      {...(error !== undefined && { [PROBLEM_GROUP]: '', tabIndex: -1 })}
    >
      <p id={`${id}-title`} className="text-sm leading-none font-medium">
        Events
        <span aria-hidden className="ml-0.5 text-destructive">
          *
        </span>
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {(Object.keys(EVENT_TYPES) as PublicEventType[]).map((type) => (
          <div key={type} className="flex items-start gap-2">
            <Checkbox
              id={`${id}-${type}`}
              aria-describedby={`${id}-${type}-hint`}
              checked={selected.includes(type)}
              onCheckedChange={(checked) => {
                onChange(checked === true ? [...selected, type] : selected.filter((item) => item !== type));
              }}
            />
            <div className="grid min-w-0 gap-1 pt-px">
              <Label htmlFor={`${id}-${type}`} className="font-mono">
                {type}
              </Label>
              <p id={`${id}-${type}-hint`} className="text-xs text-muted-foreground">
                {EVENT_TYPES[type]}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
