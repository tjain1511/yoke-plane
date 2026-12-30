import { zodResolver } from '@hookform/resolvers/zod';
import {
  type ComputeKind,
  type CreateProviderProfile,
  type ProviderProfileDetail,
  SUPPORTED_HARNESS_VERSIONS,
} from '@yoke/contracts';
import {
  Alert,
  Button,
  Field,
  Input,
  SecretInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useFieldProps,
} from '@yoke/ui';
import { type ComponentPropsWithRef, type ReactNode, useState } from 'react';
import { Controller, type UseFormReturn, useForm, useWatch } from 'react-hook-form';
import { errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import { useAddProviderProfileVersion, useCreateProviderProfile } from '../../api/queries.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { PROVIDER_NAMES } from '../providers/providers.ts';
import { useOrg } from '../shell/org-context.ts';
import {
  fieldOf,
  INSTALLABLE,
  type Installable,
  newProviderValues,
  PROVIDER_FORMS,
  type ProviderFormValues,
  providerFormSchema,
  toConfig,
  toCredentials,
  toValues,
} from './provider-form-values.ts';
import { ProviderNotes } from './provider-notes.tsx';

/** "API key" stays as it is inside a sentence, "Access key" does not. */
const lowerFirst = (text: string) =>
  /^[A-Z]{2}/.test(text) ? text : `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

interface FormProps {
  onSaved: (profile: ProviderProfileDetail) => void;
  /** For example a button that goes back. */
  leave: ReactNode;
}

interface Command<Input> {
  isPending: boolean;
  error: unknown;
  run: (
    input: Input,
    outcome: { onSuccess: (profile: ProviderProfileDetail) => void; onError: (error: unknown) => void },
  ) => Promise<void>;
}

/** Version 1 of a new profile. */
export function CreateProviderForm({ kind, ...props }: FormProps & { kind: ComputeKind }) {
  const { slug } = useOrg();
  const create = useCreateProviderProfile(slug);
  return (
    <ProviderForm
      {...props}
      kind={kind}
      command={create}
      initial={newProviderValues(kind)}
      submitLabel="Create"
      toInput={(values) => {
        const { name } = values;
        if (kind === 'local') return { kind, name };
        const input = {
          kind,
          name,
          config: toConfig(kind, values),
          credentials: toCredentials(kind, values),
        };
        // The schema of the form has checked it against the contract of this kind.
        return input as CreateProviderProfile;
      }}
    />
  );
}

/** The next version of a profile, starting from its latest one. */
export function NewVersionForm({ profile, ...props }: FormProps & { profile: ProviderProfileDetail }) {
  const { slug } = useOrg();
  const { kind, name, versions } = profile;
  const add = useAddProviderProfileVersion(slug, profile.id);
  const initial = toValues(kind, name, versions[0]?.config ?? {});
  const before = JSON.stringify(toConfig(kind, initial));
  return (
    <ProviderForm
      {...props}
      kind={kind}
      isVersion
      command={add}
      initial={initial}
      submitLabel="Create version"
      toInput={(values) => {
        const config = toConfig(kind, values);
        const credentials = toCredentials(kind, values);
        const changed = JSON.stringify(config) !== before;
        const rotated = Object.keys(credentials).length > 0;
        if (!changed && !rotated) return null;
        return { ...(changed && { config }), ...(rotated && { credentials }) };
      }}
    />
  );
}

interface ProviderFormProps<Input> extends FormProps {
  kind: ComputeKind;
  isVersion?: boolean;
  command: Command<Input>;
  initial: ProviderFormValues;
  submitLabel: string;
  /** Null when there is nothing to send. */
  toInput: (values: ProviderFormValues) => Input | null;
}

function ProviderForm<Input extends object>({
  kind,
  isVersion = false,
  command,
  initial,
  submitLabel,
  toInput,
  onSaved,
  leave,
}: ProviderFormProps<Input>) {
  const provider = PROVIDER_NAMES[kind];
  const { settings, credentials, credentialName, installsHarnesses } = PROVIDER_FORMS[kind];
  const secretName = lowerFirst(credentialName);
  const form = useForm<ProviderFormValues>({
    resolver: zodResolver(providerFormSchema(kind, { isVersion })),
    defaultValues: initial,
  });
  const [explained, setExplained] = useState(false);
  const { errors } = form.formState;

  const submit = form.handleSubmit((values) => {
    const input = toInput(values);
    if (input === null) {
      form.setError('root', { message: `Change a setting or enter a new ${secretName}.` });
      return;
    }
    // Whatever comes of it, no credential stays in the page.
    for (const { name } of credentials) form.resetField(`credentials.${name}`, { defaultValue: '' });
    setExplained(false);
    void command.run(input, {
      onSuccess: onSaved,
      onError: (error) => {
        const problems =
          hasCode(error, 'conflict') && !isVersion
            ? [{ path: 'name', message: errorMessage(error) }]
            : invalidFields(error);
        const known = problems.flatMap(({ path, message }) => {
          const field = fieldOf(kind, path);
          return field ? [{ field, message }] : [];
        });
        for (const { field, message } of known) form.setError(field, { message });
        setExplained(known.length > 0 && known.length === problems.length);
      },
    });
  });

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {!isVersion && (
        <Field
          label="Name"
          required
          hint="How your colleagues will recognize it, for example the team and the region."
          error={errors.name?.message}
        >
          <Input {...form.register('name')} autoComplete="off" />
        </Field>
      )}
      {!isVersion && <ProviderNotes kind={kind} />}
      {credentials.map(({ name, label, hint, required }, index) => (
        <Field
          key={name}
          label={isVersion ? `New ${lowerFirst(label)}` : label}
          required={required && !isVersion}
          hint={
            hint ??
            (index > 0
              ? undefined
              : isVersion
                ? 'Leave it empty to keep the current one.'
                : `From your ${provider} account. It is stored encrypted and never shown again.`)
          }
          error={errors.credentials?.[name]?.message}
        >
          <SecretInput {...form.register(`credentials.${name}`)} />
        </Field>
      ))}
      {isVersion && credentials.length > 0 && (
        <Alert variant="info" title={`A new ${secretName} must belong to the same provider account`}>
          Once this version is enabled, earlier versions use the new {secretName} too, and the old one is
          deleted. Machines that are running can only be reached with one of the account they were created in.
        </Alert>
      )}
      {settings.length > 0 && (
        <fieldset className="grid gap-5">
          <legend className="mb-4 text-sm font-semibold">Machines</legend>
          <div className="grid items-start gap-5 sm:grid-cols-2">
            {settings.map(({ name, label, hint, numeric, required, choices }) => (
              <Field
                key={name}
                label={label}
                hint={hint}
                required={required}
                error={errors.settings?.[name]?.message}
              >
                {choices ? (
                  <Controller
                    control={form.control}
                    name={`settings.${name}`}
                    render={({ field }) => (
                      <Choices choices={choices} value={field.value} onChange={field.onChange} />
                    )}
                  />
                ) : (
                  <Input
                    {...form.register(`settings.${name}`)}
                    autoComplete="off"
                    {...(numeric && { inputMode: 'decimal' })}
                  />
                )}
              </Field>
            ))}
          </div>
        </fieldset>
      )}
      {installsHarnesses && (
        <fieldset className="grid gap-5">
          <legend className="mb-1 text-sm font-semibold">Harnesses to install</legend>
          <p className="text-xs text-muted-foreground">
            Installed on every new machine at the version you choose, which makes it start later. Leave a
            field empty when the image has the harness, or nobody needs it.
          </p>
          <div className="grid items-start gap-5 sm:grid-cols-2">
            {INSTALLABLE.map((harness) => (
              <HarnessVersionFields key={harness} form={form} harness={harness} />
            ))}
          </div>
        </fieldset>
      )}
      {errors.root && <Alert variant="warning" title={errors.root.message} />}
      {command.error !== null && !explained && (
        <Alert variant="destructive" title="Nothing was saved">
          {errorMessage(command.error)}
        </Alert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {leave}
        <Button type="submit" loading={command.isPending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** Nothing chosen is the first one, and stays out of the profile. */
function Choices({
  choices,
  value,
  onChange,
}: {
  choices: Record<string, string>;
  value: string;
  onChange: (value: string) => void;
}) {
  const [usual = ''] = Object.keys(choices);
  return (
    <Select
      value={value === '' ? usual : value}
      onValueChange={(next) => {
        onChange(next === usual ? '' : next);
      }}
    >
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(choices).map(([name, label]) => (
          <SelectItem key={name} value={name}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** An exact version, or the switch that takes the newest release instead. */
function HarnessVersionFields({
  form,
  harness,
}: {
  form: UseFormReturn<ProviderFormValues>;
  harness: Installable;
}) {
  const { errors, isSubmitted } = form.formState;
  const latest = useWatch({ control: form.control, name: `latest.${harness}` });
  const name = HARNESS_NAMES[harness];
  return (
    <div className="grid gap-3">
      <Field label={`${name} version`} error={errors.harnesses?.[harness]?.message}>
        <Input
          {...form.register(`harnesses.${harness}`)}
          autoComplete="off"
          disabled={latest}
          {...(!latest && { placeholder: '1.2.3' })}
        />
      </Field>
      <Field
        layout="inline"
        label="Always latest"
        hint={latest && 'New releases are not tested with the platform.'}
      >
        <NativeSwitch
          aria-label={`Always latest: ${name}`}
          {...form.register(`latest.${harness}`, {
            onChange: ({ target }: { target: HTMLInputElement }) => {
              // Never empty after switching off: that would install nothing.
              const version = target.checked ? '' : SUPPORTED_HARNESS_VERSIONS[harness];
              form.setValue(`harnesses.${harness}`, version, { shouldValidate: isSubmitted });
            },
          })}
        />
      </Field>
    </div>
  );
}

/** Looks like `Switch`, and is a checkbox that the form can register. */
function NativeSwitch(props: ComponentPropsWithRef<'input'>) {
  return (
    <input
      {...useFieldProps(props)}
      type="checkbox"
      role="switch"
      className={[
        'touch-target relative inline-flex h-5 w-9 shrink-0 appearance-none items-center rounded-full p-0.5',
        'border border-input bg-background shadow-xs transition-colors',
        'checked:border-primary checked:bg-primary',
        'after:size-3.5 after:rounded-full after:bg-muted-foreground after:transition-[translate]',
        'checked:after:translate-x-4 checked:after:bg-primary-foreground',
      ].join(' ')}
    />
  );
}
