import { ModelId, type SettingCap, type SettingDescriptor } from '@yoke/contracts';
import {
  Button,
  Checkbox,
  Field,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@yoke/ui';
import { type ReactNode, useState } from 'react';
import { PricesField } from './prices-field.tsx';
import { MODEL_PROBLEM, type NumberDraft, TIME_UNITS, type ValueDraft } from './setting-draft.ts';
import { formatNumber, type Names, namesFor, nothingChosen, optionName } from './setting-text.ts';

const UNIT_LABELS: Record<NonNullable<SettingDescriptor['unit']>, string> = {
  seconds: '',
  hours: ' (hours)',
  days: ' (days)',
  sessions: ' (sessions)',
  micros: ' (US dollars)',
  micros_per_hour: ' per hour',
  ports: '',
  characters: ' (characters)',
  models: '',
  micros_per_million_tokens: ' (US dollars for a million tokens)',
  git_owners: '',
  bytes: ' (MB)',
  images: ' (images)',
};

function range(setting: SettingDescriptor, bound: SettingCap | undefined): string | undefined {
  const { minimum, maximum } = setting;
  if (minimum === null || maximum === null) return undefined;
  const highest = typeof bound === 'number' ? Math.min(bound, maximum) : maximum;
  return `From ${formatNumber(setting, minimum)} to ${formatNumber(setting, highest)}.`;
}

interface NumberFieldProps {
  label: string;
  setting: SettingDescriptor;
  draft: NumberDraft;
  bound: SettingCap | undefined;
  error: string | undefined;
  disabled?: boolean;
  onChange: (draft: NumberDraft) => void;
}

/** A time gets a choice of units, because nobody thinks in thousands of seconds. */
export function NumberField(props: NumberFieldProps) {
  const { label, setting, draft, bound, error, disabled = false, onChange } = props;
  const isTime = setting.unit === 'seconds';
  return (
    <div className={isTime ? 'grid grid-cols-[minmax(0,1fr)_8rem] items-start gap-3' : undefined}>
      <Field
        label={`${label}${setting.unit ? UNIT_LABELS[setting.unit] : ''}`}
        hint={range(setting, bound)}
        error={error}
      >
        <Input
          inputMode="decimal"
          autoComplete="off"
          disabled={disabled}
          value={draft.text}
          onChange={(event) => {
            onChange({ ...draft, text: event.target.value });
          }}
        />
      </Field>
      {isTime && (
        <Field label="Unit">
          <Select
            disabled={disabled}
            value={String(draft.factor)}
            onValueChange={(factor) => {
              onChange({ ...draft, factor: Number(factor) });
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TIME_UNITS.map(([name, size]) => (
                <SelectItem key={name} value={String(size)}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
    </div>
  );
}

interface OptionsFieldProps {
  setting: SettingDescriptor;
  legend: string;
  hint?: string | undefined;
  options: readonly string[];
  selected: readonly string[];
  names: Names;
  /** The options that a scope above leaves. */
  bound: SettingCap | undefined;
  error: string | undefined;
  onChange: (selected: string[]) => void;
}

export function OptionsField(props: OptionsFieldProps) {
  const { setting, legend, hint, options, selected, names, bound, error, onChange } = props;
  return (
    <Group legend={legend} hint={hint} error={error}>
      {options.map((option) => (
        <Field
          key={option}
          label={optionName(setting, option, names)}
          hint={names.aboutProfiles.get(option)}
          layout="inline"
        >
          <Checkbox
            checked={selected.includes(option)}
            // One that is no longer allowed can still be taken away.
            disabled={Array.isArray(bound) && !bound.includes(option) && !selected.includes(option)}
            onCheckedChange={(checked) => {
              onChange(checked === true ? [...selected, option] : selected.filter((item) => item !== option));
            }}
          />
        </Field>
      ))}
    </Group>
  );
}

function Group({
  legend,
  hint,
  error,
  children,
}: {
  legend: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {children}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}

export interface ValueFieldProps {
  setting: SettingDescriptor;
  draft: ValueDraft;
  names: Names;
  bound: SettingCap | undefined;
  error: string | undefined;
  onChange: (draft: ValueDraft) => void;
}

type FieldOf<Type extends ValueDraft['type']> = Omit<ValueFieldProps, 'draft'> & {
  draft: Extract<ValueDraft, { type: Type }>;
};

/** One model, from the list of the harness or by name. */
function ModelField({ setting, draft, names, error, onChange }: Omit<FieldOf<'model'>, 'bound'>) {
  const known = namesFor(setting, names);
  const [byName, setByName] = useState(draft.id !== '' && !known.has(draft.id));
  const change = (id: string) => {
    onChange({ type: 'model', id });
  };
  return (
    <div className="grid gap-3">
      <Field label="Value" error={byName ? undefined : error}>
        <RadioGroup
          value={byName ? OTHER : draft.id}
          onValueChange={(value) => {
            setByName(value === OTHER);
            change(value === OTHER ? '' : value);
          }}
        >
          <RadioGroupItem value="" label={nothingChosen(setting)} />
          {[...known].map(([id, label]) => (
            <RadioGroupItem key={id} value={id} label={label} />
          ))}
          <RadioGroupItem value={OTHER} label="Another model" />
        </RadioGroup>
      </Field>
      {byName && (
        <Field label="Name of the model" hint="As the harness knows it." error={error}>
          <Input
            autoComplete="off"
            spellCheck={false}
            value={draft.id}
            onChange={(event) => {
              change(event.target.value);
            }}
          />
        </Field>
      )}
    </div>
  );
}
/** Not the name of a model, because of the space. */
const OTHER = 'another model';

/** Models of one harness. Others than the listed ones are added by name. */
function ModelsField({ setting, draft, names, bound, error, onChange }: FieldOf<'list'>) {
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string>();
  const options = [...new Set([...namesFor(setting, names).keys(), ...draft.items])];
  const change = (items: string[]) => {
    onChange({ type: 'list', items });
  };
  const add = () => {
    const id = name.trim();
    if (!ModelId.safeParse(id).success) {
      setProblem(MODEL_PROBLEM);
      return;
    }
    setProblem(undefined);
    setName('');
    if (!draft.items.includes(id)) change([...draft.items, id]);
  };
  return (
    <div className="grid gap-3">
      <OptionsField
        setting={setting}
        legend="Value"
        hint="Choose none to allow all of them."
        options={options}
        selected={draft.items}
        names={names}
        bound={bound}
        error={error}
        onChange={(items) => {
          change(options.filter((option) => items.includes(option)));
        }}
      />
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
        <Field label="Another model" hint="Its name, as the harness knows it." error={problem}>
          <Input
            autoComplete="off"
            spellCheck={false}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              // Not the form around it.
              event.preventDefault();
              add();
            }}
          />
        </Field>
        <Button variant="outline" className="mt-6" disabled={name.trim() === ''} onClick={add}>
          Add
        </Button>
      </div>
    </div>
  );
}

/** The control that fits the type of a setting. No setting has one of its own. */
export function ValueField({ setting, draft, names, bound, error, onChange }: ValueFieldProps) {
  switch (draft.type) {
    case 'number':
      return (
        <div className="grid gap-3">
          <NumberField
            label="Value"
            setting={setting}
            draft={draft}
            bound={bound}
            error={error}
            disabled={draft.unlimited}
            onChange={(next) => {
              onChange({ ...draft, ...next });
            }}
          />
          {setting.nullable && (
            <Field label="No limit" layout="inline">
              <Checkbox
                checked={draft.unlimited}
                disabled={bound !== undefined && !draft.unlimited}
                onCheckedChange={(checked) => {
                  onChange({ ...draft, unlimited: checked === true });
                }}
              />
            </Field>
          )}
        </div>
      );
    case 'boolean':
      return (
        <Field label="Value" error={error}>
          <RadioGroup
            value={draft.on ? 'on' : 'off'}
            onValueChange={(value) => {
              onChange({ type: 'boolean', on: value === 'on' });
            }}
          >
            <RadioGroupItem value="on" label="On" disabled={bound === false} />
            <RadioGroupItem value="off" label="Off" />
          </RadioGroup>
        </Field>
      );
    case 'choice':
      return (
        <Field label="Value" error={error}>
          <RadioGroup
            value={draft.option}
            onValueChange={(option) => {
              onChange({ type: 'choice', option });
            }}
          >
            {setting.nullable && <RadioGroupItem value="" label={nothingChosen(setting)} />}
            {(setting.options ?? [...namesFor(setting, names).keys()]).map((option) => (
              <RadioGroupItem
                key={option}
                value={option}
                label={optionName(setting, option, names)}
                description={names.aboutProfiles.get(option)}
                disabled={Array.isArray(bound) && !bound.includes(option)}
              />
            ))}
          </RadioGroup>
        </Field>
      );
    case 'model':
      return <ModelField {...{ setting, draft, names, error, onChange }} />;
    case 'list': {
      if (setting.unit === 'models') {
        return <ModelsField {...{ setting, draft, names, bound, error, onChange }} />;
      }
      // A list of ids has no options of its own; what it can name are the profiles that exist.
      const options = setting.options ?? [...new Set([...names.profiles.keys(), ...draft.items])];
      return (
        <OptionsField
          setting={setting}
          legend="Value"
          hint={setting.options === null ? 'Choose none to allow every enabled one.' : undefined}
          options={options}
          selected={draft.items}
          names={names}
          bound={bound}
          error={error}
          onChange={(items) => {
            onChange({ type: 'list', items: options.filter((option) => items.includes(option)) });
          }}
        />
      );
    }
    case 'ports':
      return (
        <Field
          label="Ports"
          hint={
            Array.isArray(bound)
              ? `Separate them with commas. Within ${bound.join(', ') || 'nothing'}.`
              : 'Separate them with commas, for example 3000, 8000-8999.'
          }
          error={error}
        >
          <Input
            autoComplete="off"
            value={draft.text}
            onChange={(event) => {
              onChange({ type: 'ports', text: event.target.value });
            }}
          />
        </Field>
      );
    case 'text':
      return (
        <Field
          label="Value"
          hint={setting.nullable ? 'Leave it empty to set nothing.' : undefined}
          error={error}
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            value={draft.text}
            onChange={(event) => {
              onChange({ type: 'text', text: event.target.value });
            }}
          />
        </Field>
      );
    case 'prices':
      return (
        <PricesField
          rows={draft.rows}
          error={error}
          onChange={(rows) => {
            onChange({ type: 'prices', rows });
          }}
        />
      );
    case 'owners':
      return (
        <Field
          label="Owners"
          hint={
            Array.isArray(bound) && bound.length > 0
              ? `Separate them with commas. Within ${bound.join(', ')}.`
              : 'Separate them with commas, for example github/acme. Leave it empty to allow all of them.'
          }
          error={error}
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            value={draft.text}
            onChange={(event) => {
              onChange({ type: 'owners', text: event.target.value });
            }}
          />
        </Field>
      );
    case 'rates': {
      const ids = [...new Set([...names.profiles.keys(), ...Object.keys(draft.texts)])];
      return (
        <Group
          legend="Rates per hour"
          hint="In the currency that you use. Leave one empty when you do not know it."
          error={error}
        >
          {ids.length === 0 && <p className="text-sm">There is no compute provider yet.</p>}
          {ids.map((id) => (
            <Field key={id} label={optionName(setting, id, names)}>
              <Input
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.35"
                value={draft.texts[id] ?? ''}
                onChange={(event) => {
                  onChange({ type: 'rates', texts: { ...draft.texts, [id]: event.target.value } });
                }}
              />
            </Field>
          ))}
        </Group>
      );
    }
  }
}
