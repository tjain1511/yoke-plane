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
  cn,
  Field,
  FormSection,
  Input,
  SaveBar,
  SecretInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '@yoke/ui';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Controller, type UseFormReturn, useForm, useWatch } from 'react-hook-form';
import { errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import {
  useAddProviderProfileVersion,
  useCreateProviderProfile,
  useProviderRegions,
} from '../../api/queries.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { PROVIDER_NAMES } from '../providers/providers.ts';
import { useOrg } from '../shell/org-context.ts';
import {
  fieldOf,
  INSTALLABLE,
  type Installable,
  newProviderValues,
  NOTE_HINT,
  PROVIDER_FORMS,
  type ProviderFormValues,
  providerFormSchema,
  toConfig,
  toCredentials,
  toValues,
} from './provider-form-values.ts';
import { ProviderNotes } from './provider-notes.tsx';
import { nearestRegion, regionAdvice } from './region-advice.ts';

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
        const name = values.name;
        const note = values.note === '' ? {} : { note: values.note };
        if (kind === 'local') return { kind, name, ...note };
        const input = {
          kind,
          name,
          ...note,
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
    mode: 'onChange',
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
      className="grid grid-cols-1 gap-6"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {!isVersion && <ProviderNotes kind={kind} />}
      <FormSection>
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
        {!isVersion && (
          <Field
            label="Note"
            hint={`People see it when they choose a provider. ${NOTE_HINT}`}
            error={errors.note?.message}
          >
            <Textarea {...form.register('note')} rows={2} />
          </Field>
        )}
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
            deleted. Machines that are running can only be reached with one of the account they were created
            in.
          </Alert>
        )}
      </FormSection>
      {settings.length > 0 && (
        <FormSection title="Machines" headingAs="h3">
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
              ) : name === 'region' ? (
                <RegionInput form={form} kind={kind} suggests={!isVersion} />
              ) : (
                <Input
                  {...form.register(`settings.${name}`)}
                  autoComplete="off"
                  {...(numeric && { inputMode: 'decimal' })}
                />
              )}
            </Field>
          ))}
        </FormSection>
      )}
      {installsHarnesses && (
        <FormSection
          title="Harnesses to install"
          headingAs="h3"
          description="Installed on every new machine at the version you choose, which makes it start later. Leave a field empty when the image has the harness, or nobody needs it."
        >
          {INSTALLABLE.map((harness) => (
            <HarnessVersionFields key={harness} form={form} harness={harness} />
          ))}
        </FormSection>
      )}
      {errors.root && <Alert variant="warning" title={errors.root.message} />}
      {command.error !== null && !explained && (
        <Alert variant="destructive" title="Nothing was saved">
          {errorMessage(command.error)}
        </Alert>
      )}
      <SaveBar>
        {leave}
        <Button type="submit" loading={command.isPending}>
          {submitLabel}
        </Button>
      </SaveBar>
    </form>
  );
}

/** Any region can be typed in. A new profile starts with the nearest one. */
function RegionInput({
  form,
  kind,
  suggests,
}: {
  form: UseFormReturn<ProviderFormValues>;
  kind: ComputeKind;
  suggests: boolean;
}) {
  const id = useId();
  const { slug } = useOrg();
  const regions = useProviderRegions(slug).data?.items;
  const nearest = suggests ? nearestRegion(regions, kind)?.region : undefined;
  const { setValue, getFieldState } = form;
  useEffect(() => {
    // Somebody may have been faster.
    if (nearest !== undefined && !getFieldState('settings.region').isDirty) {
      setValue('settings.region', nearest);
    }
  }, [nearest, setValue, getFieldState]);
  const region = useWatch({ control: form.control, name: 'settings.region' });
  const advice = regionAdvice(regions, kind, region);
  return (
    <div className="grid grid-cols-1 gap-2">
      <Input {...form.register('settings.region')} autoComplete="off" list={id} />
      <datalist id={id}>
        {regions
          ?.filter((item) => item.kind === kind)
          .map(({ region: name, place, distanceMs }) => (
            <option key={name} value={name}>
              {distanceMs === null ? place : `${place}, about ${String(Math.round(distanceMs))} ms away`}
            </option>
          ))}
      </datalist>
      {advice && (
        <p
          role="status"
          className={cn('text-xs', advice.isWarning ? 'text-warning' : 'text-muted-foreground')}
        >
          {advice.text}
        </p>
      )}
    </div>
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
    <div className="grid grid-cols-1 gap-3">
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
        <Switch
          aria-label={`Always latest: ${name}`}
          checked={latest}
          onCheckedChange={(checked) => {
            form.setValue(`latest.${harness}`, checked);
            // Never empty after switching off: that would install nothing.
            const version = checked ? '' : SUPPORTED_HARNESS_VERSIONS[harness];
            form.setValue(`harnesses.${harness}`, version, { shouldValidate: isSubmitted });
          }}
        />
      </Field>
    </div>
  );
}
