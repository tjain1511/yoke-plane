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
  /** In PEM. */
  caCertificate: string;
  auth: 'token' | 'approle' | 'jwt';
  authMount: string;
  /** For `jwt` only. */
  role: string;
  engine: 'kv2' | 'dynamic' | 'none';
  /** Names, with commas or spaces between them. */
  tokenPolicies: string;
  tokenMinutes: string;
  /** How AWS is asked. */
  awsAuth: 'access_key' | 'web_identity';
  audience: string;
  sessionTags: boolean;
  sessionPolicy: string;
  mount: string;
  path: string;
  /** Of AWS IAM Identity Center. */
  startUrl: string;
  ssoRegion: string;
  /** Chosen on the page of the connection, after signing in. */
  accountId: string;
  accountName: string;
  roleName: string;
  region: string;
  roleArn: string;
  externalId: string;
  sessionName: string;
  minutes: string;
  endpoint: string;
  serverPublicKey: string;
  /** Lists, with commas, spaces or lines between their items. */
  routes: string;
  firstAddress: string;
  machines: string;
  dnsServers: string;
  dnsDomains: string;
}
/** Kept apart from the rest, so that they can be cleared alone. */
export const NO_CREDENTIAL = {
  value: '',
  token: '',
  roleId: '',
  secretId: '',
  accessKeyId: '',
  secretAccessKey: '',
  presharedKey: '',
};
/** Parts that a source works without. */
const OPTIONAL: readonly (keyof typeof NO_CREDENTIAL)[] = ['presharedKey'];
export type CredentialValues = typeof NO_CREDENTIAL;
export type SourceField = keyof SourceValues | keyof CredentialValues;
export type SourceProblems = Partial<Record<SourceField, string>>;

/** What the fields of a kind start with. */
const AUDIENCES = { aws_role: 'sts.amazonaws.com', vault: 'vault' } as const;
export const NEW_SOURCE: SourceValues = {
  kind: 'static',
  address: '',
  namespace: '',
  caCertificate: '',
  auth: 'approle',
  authMount: 'approle',
  role: '',
  engine: 'kv2',
  tokenPolicies: '',
  tokenMinutes: '60',
  awsAuth: 'access_key',
  audience: '',
  sessionTags: true,
  sessionPolicy: '',
  mount: 'secret',
  path: '',
  startUrl: '',
  ssoRegion: '',
  accountId: '',
  accountName: '',
  roleName: '',
  region: '',
  roleArn: '',
  externalId: '',
  sessionName: 'yoke-{sessionId}',
  minutes: '60',
  endpoint: '',
  serverPublicKey: '',
  routes: '',
  firstAddress: '',
  machines: '10',
  dnsServers: '',
  dnsDomains: '',
};

/** The settings that are stored. The credential never comes back, so its fields start empty. */
export function sourceValues(config: SecretSourceConfig): SourceValues {
  if (config.kind === 'static') return NEW_SOURCE;
  if (config.kind === 'vpn_wireguard') {
    return {
      ...NEW_SOURCE,
      ...config,
      routes: config.routes.join(', '),
      machines: String(config.machines),
      dnsServers: config.dnsServers.join(', '),
      dnsDomains: config.dnsDomains.join(', '),
    };
  }
  if (config.kind === 'aws_sso') {
    const { accountId = '', accountName = '', roleName = '', ...portal } = config;
    return { ...NEW_SOURCE, ...portal, accountId, accountName, roleName };
  }
  if (config.kind === 'vault') {
    const { tokenSeconds, tokenPolicies, audience, ...vault } = config;
    return {
      ...NEW_SOURCE,
      ...vault,
      namespace: vault.namespace ?? '',
      caCertificate: vault.caCertificate ?? '',
      role: vault.role ?? '',
      path: vault.path ?? '',
      audience: audience === AUDIENCES.vault ? '' : audience,
      tokenPolicies: tokenPolicies.join(', '),
      tokenMinutes: String(tokenSeconds / 60),
    };
  }
  const { durationSeconds, auth, audience, ...role } = config;
  return {
    ...NEW_SOURCE,
    ...role,
    awsAuth: auth,
    audience: audience === AUDIENCES.aws_role ? '' : audience,
    externalId: role.externalId ?? '',
    sessionPolicy: role.sessionPolicy ?? '',
    minutes: String(durationSeconds / 60),
  };
}

/** Which parts of the credential a source of this kind takes. */
export function credentialFields({ kind, auth, awsAuth }: SourceValues): (keyof CredentialValues)[] {
  if (kind === 'static') return ['value'];
  if (kind === 'vpn_wireguard') return ['presharedKey'];
  if (kind === 'aws_sso') return [];
  if (kind === 'aws_role') return awsAuth === 'web_identity' ? [] : ['accessKeyId', 'secretAccessKey'];
  if (auth === 'jwt') return [];
  return auth === 'token' ? ['token'] : ['roleId', 'secretId'];
}

/** Null, which no setting is, when it is no whole number. */
const secondsOf = (minutes: string): number | null =>
  /^\d+$/.test(minutes.trim()) ? Number(minutes) * 60 : null;
const listOf = (text: string): string[] => text.split(/[\s,]+/).filter((item) => item !== '');
const optional = (name: string, value: string) => (value.trim() === '' ? {} : { [name]: value.trim() });

function configOf(values: SourceValues): unknown {
  const { kind, auth, engine } = values;
  if (kind === 'static') return { kind };
  if (kind === 'vpn_wireguard') {
    return {
      kind,
      endpoint: values.endpoint.trim(),
      serverPublicKey: values.serverPublicKey.trim(),
      routes: listOf(values.routes),
      firstAddress: values.firstAddress.trim(),
      machines: /^\d+$/.test(values.machines.trim()) ? Number(values.machines) : null,
      dnsServers: listOf(values.dnsServers),
      dnsDomains: listOf(values.dnsDomains),
    };
  }
  if (kind === 'vault') {
    return {
      kind,
      address: values.address.trim(),
      ...optional('namespace', values.namespace),
      ...optional('caCertificate', values.caCertificate),
      auth,
      ...(auth !== 'token' && optional('authMount', values.authMount)),
      ...(auth === 'jwt' && { ...optional('role', values.role), ...optional('audience', values.audience) }),
      engine,
      ...(engine === 'kv2' && optional('mount', values.mount)),
      ...(engine !== 'none' && optional('path', values.path)),
      tokenPolicies: listOf(values.tokenPolicies),
      tokenSeconds: secondsOf(values.tokenMinutes),
    };
  }
  if (kind === 'aws_sso') {
    return {
      kind,
      startUrl: values.startUrl.trim(),
      ssoRegion: values.ssoRegion.trim(),
      region: values.region.trim(),
      ...optional('accountId', values.accountId),
      ...optional('accountName', values.accountName),
      ...optional('roleName', values.roleName),
    };
  }
  return {
    kind,
    region: values.region.trim(),
    roleArn: values.roleArn.trim(),
    auth: values.awsAuth,
    ...(values.awsAuth === 'access_key'
      ? optional('externalId', values.externalId)
      : optional('audience', values.audience)),
    ...optional('sessionName', values.sessionName),
    ...optional('sessionPolicy', values.sessionPolicy),
    sessionTags: values.sessionTags,
    durationSeconds: secondsOf(values.minutes),
  };
}

const EMPTY: Partial<Record<SourceField, string>> = {
  address: 'Enter the address of the Vault.',
  path: 'Enter the path of the secret.',
  region: 'Enter a region.',
  startUrl: 'Enter the address of the access portal.',
  ssoRegion: 'Enter a region.',
  roleArn: 'Enter the ARN of the role.',
  role: 'Enter the role in Vault.',
  value: 'Enter the value.',
  token: 'Enter the token.',
  roleId: 'Enter the role ID.',
  secretId: 'Enter the secret ID.',
  accessKeyId: 'Enter the access key ID.',
  secretAccessKey: 'Enter the secret access key.',
  endpoint: 'Enter the address of the server.',
  serverPublicKey: 'Enter the public key of the server.',
  routes: 'Enter at least one range.',
  firstAddress: 'Enter an address.',
};
const NUMBERS: Partial<Record<SourceField, string>> = {
  machines: 'Enter a whole number from 1 to 64.',
  minutes: 'Enter a whole number from 15 to 720.',
  tokenMinutes: 'Enter a whole number from 1 to 720.',
};

/** The field that shows a problem with this part of the request. */
export function fieldOf(path: string): SourceField | null {
  const parts = path.split('.');
  if (parts.includes('tokenPolicies')) return 'tokenPolicies';
  const list = (['routes', 'dnsServers', 'dnsDomains'] as const).find((name) => parts.includes(name));
  if (list) return list;
  const name = parts.at(-1) ?? '';
  if (name === 'durationSeconds') return 'minutes';
  if (name === 'tokenSeconds') return 'tokenMinutes';
  return name in NEW_SOURCE || name in NO_CREDENTIAL ? (name as SourceField) : null;
}

export type CheckedSource =
  { ok: true; input: PutSecretSourceConfiguration } | { ok: false; problems: SourceProblems };

/** Checks everything that the page can know. The API checks again. */
export function checkSource(values: SourceValues, credential: CredentialValues): CheckedSource {
  const problems: SourceProblems = {};
  const parts = credentialFields(values).filter(
    (field) => !OPTIONAL.includes(field) || credential[field].trim() !== '',
  );
  const all = { ...values, ...credential };
  const config = configOf(values);
  for (const field of parts) if (all[field].trim() === '') problems[field] = EMPTY[field] ?? 'Enter it.';
  const parsed = PutSecretSourceConfiguration.safeParse({
    config,
    ...(parts.length > 0 && {
      credential: Object.fromEntries(parts.map((field) => [field, credential[field]])),
    }),
  });
  for (const { path, message, code } of parsed.error?.issues ?? []) {
    const field = fieldOf(path.map(String).join('.'));
    if (field === null) {
      // A union does not say which part is wrong. Only their length is left to be.
      for (const part of parts) problems[part] ??= 'This is not a valid credential.';
      continue;
    }
    const empty = String(all[field]).trim() === '' ? EMPTY[field] : undefined;
    problems[field] ??= empty ?? (code === 'custom' ? undefined : NUMBERS[field]) ?? sentence(message);
  }
  return parsed.success && Object.keys(problems).length === 0
    ? { ok: true, input: parsed.data }
    : { ok: false, problems };
}
