import {
  AwsEc2ProviderConfig,
  AwsEc2ProviderCredentials,
  type ComputeKind,
  DaytonaProviderConfig,
  DaytonaProviderCredentials,
  LATEST_VERSION,
  LocalProviderConfig,
  type MachineDesktop,
  PROVIDER_NOTE_LIMIT,
  RailwayProviderConfig,
  RailwayProviderCredentials,
  SUPPORTED_HARNESS_VERSIONS,
} from '@yoke/contracts';
import { z } from 'zod';

export type Installable = NonNullable<DaytonaProviderConfig['harnesses']>[number]['kind'];
export const INSTALLABLE = DaytonaProviderConfig.shape.harnesses.unwrap().element.shape.kind.options;

interface FieldText {
  label: string;
  hint?: string;
  /** Shown when the contract refuses the value, or when a required one is missing. */
  problem: string;
  /** For a setting with fixed values: what each is called. The first one is what nobody has to choose. */
  choices?: Record<string, string>;
}
export interface FormField extends FieldText {
  name: string;
  required: boolean;
  numeric: boolean;
}
export interface ProviderKindForm {
  config: z.ZodObject;
  settings: readonly FormField[];
  /** All of them are secret. */
  credentials: readonly FormField[];
  /** What to call the credentials as a whole. */
  credentialName: string;
  installsHarnesses: boolean;
}

/** The contract says which fields there are, which are required and which are numbers. */
function fieldsOf({ shape }: z.ZodObject, texts: Record<string, FieldText>): FormField[] {
  return Object.entries(texts).map(([name, text]) => {
    const schema = shape[name] as z.ZodType;
    const required = !schema.safeParse(undefined).success;
    const inner = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema;
    return { ...text, name, required, numeric: inner instanceof z.ZodNumber };
  });
}

type Names<Schema extends z.ZodObject> = Exclude<Extract<keyof z.infer<Schema>, string>, 'harnesses'>;

/** Needs a text for every field of the contract; a new one there does not compile without one here. */
const formOf = <Config extends z.ZodObject, Credentials extends z.ZodObject>(
  config: Config,
  settings: Record<Names<Config>, FieldText>,
  credentials: Credentials,
  credentialTexts: Record<Names<Credentials>, FieldText>,
  credentialName: string,
): ProviderKindForm => ({
  config,
  settings: fieldsOf(config, settings),
  credentials: fieldsOf(credentials, credentialTexts),
  credentialName,
  installsHarnesses: 'harnesses' in config.shape,
});

const DESKTOP: FieldText = {
  label: 'Desktop',
  hint: 'The screen of a machine, opened in the browser. Installing it takes about a minute.',
  problem: 'Choose when machines get it.',
  choices: {
    on_demand: 'When somebody opens it',
    always: 'With every machine',
    off: 'Never',
  } satisfies Record<MachineDesktop, string>,
};

const ABOVE_ZERO = 'Enter a number above 0.';
const WHOLE = 'Enter a whole number above 0.';

export const PROVIDER_FORMS: Record<ComputeKind, ProviderKindForm> = {
  local: formOf(LocalProviderConfig, {}, z.strictObject({}), {}, 'Credentials'),
  daytona: formOf(
    DaytonaProviderConfig,
    {
      region: {
        label: 'Region',
        hint: 'A region ID of Daytona. Without one, Daytona chooses, and may choose another country each time.',
        problem: 'This region ID is too long.',
      },
      image: {
        label: 'Image',
        hint: 'A container image to start machines from. Leave it empty for the default.',
        problem: 'This image name is too long.',
      },
      cpu: {
        label: 'Guaranteed CPU cores',
        hint: 'Always there, and paid for while a machine runs. A core is 2 vCPU. Leave it empty for 1.',
        problem: ABOVE_ZERO,
      },
      cpuMax: {
        label: 'Most CPU cores',
        hint: 'What a machine may use when Daytona has room. Only what it uses is paid for. Leave it empty for 16.',
        problem: 'Enter a multiple of 0.5 that is not less than the guaranteed cores.',
      },
      memoryMib: {
        label: 'Guaranteed memory (MiB)',
        hint: 'Always there, and paid for while a machine runs. Leave it empty for 2048.',
        problem: WHOLE,
      },
      memoryMaxMib: {
        label: 'Most memory (MiB)',
        hint: 'What a machine may use when Daytona has room. Leave it empty for the most that the plan allows.',
        problem: 'Enter a whole number that is not less than the guaranteed memory.',
      },
      diskMib: {
        label: 'Guaranteed disk (MiB)',
        hint: 'Leave it empty for the default of Daytona, 10240.',
        problem: WHOLE,
      },
      diskMaxMib: {
        label: 'Most disk (MiB)',
        hint: 'How far the disk can grow. Leave it empty for 262144.',
        problem: 'Enter a whole number that is not less than the guaranteed disk.',
      },
      desktop: DESKTOP,
    },
    DaytonaProviderCredentials,
    { apiKey: { label: 'API key', problem: 'Enter the API key.' } },
    'API key',
  ),
  'aws-ec2': formOf(
    AwsEc2ProviderConfig,
    {
      region: {
        label: 'Region',
        hint: 'For example eu-west-1.',
        problem: 'Enter an AWS region, for example eu-west-1.',
      },
      instanceType: {
        label: 'Instance type',
        hint: 'It decides CPU and memory. Leave it empty for t3.small, which has 2 vCPU and 2 GiB.',
        problem: 'Enter an instance type, for example t3.small.',
      },
      imageId: {
        label: 'Machine image (AMI)',
        hint: 'Ubuntu, or something close to it. Leave it empty for the newest Ubuntu LTS.',
        problem: 'Enter an AMI ID. It starts with ami-.',
      },
      subnetId: {
        label: 'Subnet',
        hint: 'It must give machines a public address. Leave it empty for the default network.',
        problem: 'Enter a subnet ID. It starts with subnet-.',
      },
      volumeGib: {
        label: 'Disk (GiB)',
        hint: 'Leave it empty for 16.',
        problem: 'Enter a whole number from 8 to 1000.',
      },
      desktop: DESKTOP,
    },
    AwsEc2ProviderCredentials,
    {
      accessKeyId: { label: 'Access key ID', problem: 'Enter the access key ID.' },
      secretAccessKey: { label: 'Secret access key', problem: 'Enter the secret access key.' },
      sessionToken: {
        label: 'Session token',
        hint: 'Only for temporary credentials. The provider stops working when they expire.',
        problem: 'This session token is too long.',
      },
    },
    'Access key',
  ),
  railway: formOf(
    RailwayProviderConfig,
    {
      projectId: {
        label: 'Project ID',
        hint: 'Use a project with nothing else in it.',
        problem: 'Enter the ID of the project, a UUID.',
      },
      environment: {
        label: 'Environment',
        hint: 'Leave it empty for production.',
        problem: 'This name is too long.',
      },
      environmentId: {
        label: 'Environment ID',
        hint: 'Instead of the name, for an environment that may be renamed.',
        problem: 'Enter the ID of the environment, a UUID.',
      },
      region: {
        label: 'Region',
        hint: 'Leave it empty for the preferred region of the workspace.',
        problem: 'This region is too long.',
      },
      image: {
        label: 'Image',
        hint: 'A container image to start machines from. Leave it empty for the default.',
        problem: 'This image name is too long.',
      },
      cpu: { label: 'vCPU', hint: 'Leave it empty for the default of the plan.', problem: ABOVE_ZERO },
      memoryMib: {
        label: 'Memory (MiB)',
        hint: 'Leave it empty for the default of the plan.',
        problem: WHOLE,
      },
      desktop: DESKTOP,
    },
    RailwayProviderCredentials,
    { token: { label: 'Workspace token', problem: 'Enter the workspace token.' } },
    'Token',
  ),
};

/** The credentials in the middle of a sentence: "API key", but "access key". */
export const credentialWords = (kind: ComputeKind): string =>
  PROVIDER_FORMS[kind].credentialName.replace(/^[A-Z](?![A-Z])/, (letter) => letter.toLowerCase());

export const NOTE_HINT = 'For example: For heavy builds. Costs more while it runs.';

/** Every field as the text that is in it. The contract judges the result. */
export interface ProviderFormValues {
  name: string;
  /** Only of a new profile. Later it has a dialog of its own. */
  note: string;
  credentials: Record<string, string>;
  settings: Record<string, string>;
  /** Exact versions. An empty one installs nothing. */
  harnesses: Record<Installable, string>;
  /** Installs the newest release, whatever `harnesses` says. */
  latest: Record<Installable, boolean>;
}

const eachInstallable = <Value>(valueOf: (harness: Installable) => Value) =>
  Object.fromEntries(INSTALLABLE.map((harness) => [harness, valueOf(harness)])) as Record<Installable, Value>;

const Texts = z.record(z.string(), z.string());
const CREDENTIAL_LIMIT = 10_000;

/** `isVersion`: credentials are only needed when some are entered, since the current ones can stay. */
export const providerFormSchema = (kind: ComputeKind, { isVersion }: { isVersion: boolean }) =>
  z
    .object({
      name: z.string().trim().min(1, 'Enter a name.').max(120, 'The name can have at most 120 characters.'),
      note: z
        .string()
        .trim()
        .max(PROVIDER_NOTE_LIMIT, `The note can have at most ${String(PROVIDER_NOTE_LIMIT)} characters.`),
      credentials: Texts,
      settings: Texts,
      harnesses: z.object(eachInstallable(() => z.string())),
      latest: z.object(eachInstallable(() => z.boolean())),
    })
    .superRefine((values, ctx) => {
      const { credentials, settings, config: schema } = PROVIDER_FORMS[kind];
      const problem = (path: string[], message: string) => {
        ctx.addIssue({ code: 'custom', path, message });
      };
      const entered = toCredentials(kind, values);
      const needed = !isVersion || Object.keys(entered).length > 0;
      for (const field of credentials) {
        const { length } = entered[field.name] ?? '';
        if (length > CREDENTIAL_LIMIT) problem(['credentials', field.name], 'This is too long.');
        if (length === 0 && field.required && needed) problem(['credentials', field.name], field.problem);
      }
      const config = toConfig(kind, values);
      for (const { path } of schema.safeParse(config).error?.issues ?? []) {
        const [name, index] = path;
        if (name === 'harnesses') {
          const harness = toInstalled(values)[Number(index)]?.kind;
          if (harness) problem(['harnesses', harness], 'Enter an exact version, for example 1.2.3.');
        } else {
          const field = settings.find((item) => item.name === name);
          if (field) problem(['settings', field.name], field.problem);
        }
      }
      // The contract takes it, but only the switch says what it means.
      for (const harness of INSTALLABLE) {
        const typed = !values.latest[harness] && values.harnesses[harness].trim() === LATEST_VERSION;
        if (typed) problem(['harnesses', harness], 'Turn on Always latest instead.');
      }
    });

const filled = (texts: Record<string, string>, { name }: FormField): string => (texts[name] ?? '').trim();

const toInstalled = ({ harnesses, latest }: Pick<ProviderFormValues, 'harnesses' | 'latest'>) =>
  INSTALLABLE.flatMap((kind) => {
    const version = latest[kind] ? LATEST_VERSION : harnesses[kind].trim();
    return version === '' ? [] : [{ kind, version }];
  });

/** Leaves out what is empty, so that the adapter's defaults apply. */
export function toConfig(
  kind: ComputeKind,
  { settings, ...choices }: Pick<ProviderFormValues, 'settings' | 'harnesses' | 'latest'>,
): Record<string, unknown> {
  const form = PROVIDER_FORMS[kind];
  const chosen = form.settings.flatMap((field) => {
    const text = filled(settings, field);
    return text === '' ? [] : [[field.name, field.numeric ? Number(text) : text] as const];
  });
  const installed = toInstalled(choices);
  return {
    ...Object.fromEntries(chosen),
    ...(form.installsHarnesses && installed.length > 0 && { harnesses: installed }),
  };
}

/** Only what was entered. */
export const toCredentials = (
  kind: ComputeKind,
  { credentials }: Pick<ProviderFormValues, 'credentials'>,
): Record<string, string> =>
  Object.fromEntries(
    PROVIDER_FORMS[kind].credentials.flatMap((field) => {
      const text = filled(credentials, field);
      return text === '' ? [] : [[field.name, text]];
    }),
  );

const Installed = z.array(z.object({ kind: z.string(), version: z.string() })).catch([]);

export function toValues(
  kind: ComputeKind,
  name: string,
  config: Record<string, unknown>,
): ProviderFormValues {
  const { settings, credentials } = PROVIDER_FORMS[kind];
  const installed = Installed.parse(config['harnesses']);
  const versionOf = (harness: Installable) => installed.find(({ kind }) => kind === harness)?.version ?? '';
  const shown = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return {
    name,
    note: '',
    credentials: Object.fromEntries(credentials.map((field) => [field.name, ''])),
    settings: Object.fromEntries(settings.map((field) => [field.name, shown(config[field.name])])),
    harnesses: eachInstallable((harness) => {
      const version = versionOf(harness);
      return version === LATEST_VERSION ? '' : version;
    }),
    latest: eachInstallable((harness) => versionOf(harness) === LATEST_VERSION),
  };
}

/** A new profile starts with the versions that were tried with the platform. */
export const newProviderValues = (kind: ComputeKind): ProviderFormValues => ({
  ...toValues(kind, '', {}),
  harnesses: { ...SUPPORTED_HARNESS_VERSIONS },
});

/** The field that a path of the API's answer belongs to. */
export function fieldOf(
  kind: ComputeKind,
  path: string,
): 'name' | 'note' | `credentials.${string}` | `settings.${string}` | null {
  if (path === 'name' || path === 'note') return path;
  const { credentials, settings } = PROVIDER_FORMS[kind];
  const secret = credentials.find(({ name }) => path === `credentials.${name}`);
  if (secret) return `credentials.${secret.name}`;
  const setting = settings.find(({ name }) => path === `config.${name}` || path === name);
  return setting ? `settings.${setting.name}` : null;
}
