import {
  PutSecretSourceConfiguration,
  type SecretSourceConfig,
  type SecretSourceKind,
} from '@yoke/contracts';
import { sentence } from '../../lib/format.ts';

/** What is in the fields. Those of other kinds keep their text and are not sent. */
export interface SourceValues {
  kind: SecretSourceKind;
  address: string;
  namespace: string;
  auth: 'token' | 'approle';
  authMount: string;
  engine: 'kv2' | 'dynamic';
  mount: string;
  path: string;
  region: string;
  roleArn: string;
  externalId: string;
  sessionName: string;
  minutes: string;
}
/** Kept apart from the rest, so that they can be cleared alone. */
export const NO_CREDENTIAL = {
  value: '',
  token: '',
  roleId: '',
  secretId: '',
  accessKeyId: '',
  secretAccessKey: '',
};
export type CredentialValues = typeof NO_CREDENTIAL;
export type SourceField = keyof SourceValues | keyof CredentialValues;
export type SourceProblems = Partial<Record<SourceField, string>>;

export const NEW_SOURCE: SourceValues = {
  kind: 'static',
  address: '',
  namespace: '',
  auth: 'approle',
  authMount: 'approle',
  engine: 'kv2',
  mount: 'secret',
  path: '',
  region: '',
  roleArn: '',
  externalId: '',
  sessionName: 'yoke-{sessionId}',
  minutes: '60',
};

/** The settings that are stored. The credential never comes back, so its fields start empty. */
export function sourceValues(config: SecretSourceConfig): SourceValues {
  if (config.kind === 'static') return NEW_SOURCE;
  if (config.kind === 'vault') return { ...NEW_SOURCE, ...config, namespace: config.namespace ?? '' };
  const { durationSeconds, ...role } = config;
  return { ...NEW_SOURCE, ...role, externalId: role.externalId ?? '', minutes: String(durationSeconds / 60) };
}

/** Which parts of the credential a source of this kind takes. */
export function credentialFields({ kind, auth }: SourceValues): (keyof CredentialValues)[] {
  if (kind === 'static') return ['value'];
  if (kind === 'aws_role') return ['accessKeyId', 'secretAccessKey'];
  return auth === 'token' ? ['token'] : ['roleId', 'secretId'];
}

const optional = (name: string, value: string) => (value.trim() === '' ? {} : { [name]: value.trim() });

function configOf(values: SourceValues): unknown {
  const { kind, auth, engine } = values;
  if (kind === 'static') return { kind };
  if (kind === 'vault') {
    return {
      kind,
      address: values.address.trim(),
      ...optional('namespace', values.namespace),
      auth,
      ...(auth === 'approle' && optional('authMount', values.authMount)),
      engine,
      ...(engine === 'kv2' && optional('mount', values.mount)),
      path: values.path,
    };
  }
  return {
    kind,
    region: values.region.trim(),
    roleArn: values.roleArn.trim(),
    ...optional('externalId', values.externalId),
    ...optional('sessionName', values.sessionName),
    durationSeconds: /^\d+$/.test(values.minutes.trim()) ? Number(values.minutes) * 60 : null,
  };
}

const EMPTY: Partial<Record<SourceField, string>> = {
  address: 'Enter the address of the Vault.',
  path: 'Enter the path of the secret.',
  region: 'Enter a region.',
  roleArn: 'Enter the ARN of the role.',
  value: 'Enter the value.',
  token: 'Enter the token.',
  roleId: 'Enter the role ID.',
  secretId: 'Enter the secret ID.',
  accessKeyId: 'Enter the access key ID.',
  secretAccessKey: 'Enter the secret access key.',
};
const MINUTES = 'Enter a whole number from 15 to 720.';

/** The field that shows a problem with this part of the request. */
export function fieldOf(path: string): SourceField | null {
  const name = path.split('.').at(-1) ?? '';
  if (name === 'durationSeconds') return 'minutes';
  return name in NEW_SOURCE || name in NO_CREDENTIAL ? (name as SourceField) : null;
}

export type CheckedSource =
  { ok: true; input: PutSecretSourceConfiguration } | { ok: false; problems: SourceProblems };

/** Checks everything that the page can know. The API checks again. */
export function checkSource(values: SourceValues, credential: CredentialValues): CheckedSource {
  const problems: SourceProblems = {};
  const parts = credentialFields(values);
  const all = { ...values, ...credential };
  const config = configOf(values);
  for (const field of parts) if (all[field].trim() === '') problems[field] = EMPTY[field] ?? 'Enter it.';
  const parsed = PutSecretSourceConfiguration.safeParse({
    config,
    credential: Object.fromEntries(parts.map((field) => [field, credential[field]])),
  });
  for (const { path, message } of parsed.error?.issues ?? []) {
    const field = fieldOf(path.map(String).join('.'));
    if (field === null) {
      // A union does not say which part is wrong. Only their length is left to be.
      for (const part of parts) problems[part] ??= 'This is not a valid credential.';
      continue;
    }
    const empty = all[field].trim() === '' ? EMPTY[field] : undefined;
    problems[field] ??= empty ?? (field === 'minutes' ? MINUTES : sentence(message));
  }
  return parsed.success && Object.keys(problems).length === 0
    ? { ok: true, input: parsed.data }
    : { ok: false, problems };
}
