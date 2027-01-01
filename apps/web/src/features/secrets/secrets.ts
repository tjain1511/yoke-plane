import {
  type AwsSignInView,
  deliveredVariables,
  type SecretBindingView,
  type SecretDelivery,
  type SecretSourceKind,
  type SecretSourceView,
} from '@yoke/contracts';
import { formatRelative } from '@yoke/ui';

export const SOURCE_NAMES: Record<SecretSourceKind, string> = {
  static: 'Fixed value',
  vault: 'HashiCorp Vault',
  aws_role: 'AWS role',
  aws_sso: 'AWS Identity Center',
  vpn_wireguard: 'Private network',
};

export const SOURCE_DESCRIPTIONS: Record<SecretSourceKind, string> = {
  static: 'One value that you enter here, such as a token.',
  vault: 'Secrets and new credentials from your Vault, or a short-lived token for it.',
  aws_role: 'Temporary keys of a role in your AWS account, made for every turn.',
  aws_sso:
    'Somebody signs in to AWS in their browser. Sessions get temporary keys for one of their accounts.',
  vpn_wireguard: 'Machines join your network over WireGuard, and reach only the ranges that you name.',
};

/** What everybody who gives a value to a session has to know (decision 0017). */
export const EXPOSURE =
  'Values are read anew for every turn. Anything that runs in the machine during a turn can read them, the agent included.';

export const AWS_KEYS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'] as const;

/** Whether AWS programs can fetch keys from it. */
export const givesAwsKeys = (kind: SecretSourceKind | undefined): boolean =>
  kind === 'aws_role' || kind === 'aws_sso';

/** What a connection waits for before it can give anything, or null. */
export function awaitsSignIn({
  config,
  signIn,
}: Pick<SecretSourceView, 'config' | 'signIn'>): 'sign_in' | 'account' | null {
  if (config.kind !== 'aws_sso') return null;
  if (signIn?.status !== 'signed_in') return 'sign_in';
  return config.accountId === undefined ? 'account' : null;
}

/** The fields of a source as far as they are known. What a Vault holds is known only to the Vault. */
export function fieldsOf(kind: SecretSourceKind): readonly string[] | null {
  if (kind === 'vault') return null;
  if (kind === 'vpn_wireguard') return [];
  return kind === 'static' ? ['value'] : AWS_KEYS;
}

/** The names of the variables, or null when it sets none. */
export const variablesOf = (delivery: SecretDelivery): string[] | null =>
  delivery.type === 'environment' || delivery.type === 'vault_token'
    ? Object.keys(deliveredVariables(delivery)).sort()
    : null;

export const deliveryText = (delivery: SecretDelivery): string => {
  if (delivery.type === 'aws_container') return 'Keys for AWS programs';
  if (delivery.type === 'private_network') {
    return delivery.required ? 'A private network, needed for turns' : 'A private network';
  }
  return Object.keys(deliveredVariables(delivery)).sort().join(', ');
};

/** Why the next turn of a session with this binding would not get it, as far as is known. */
export const bindingProblem = ({ source }: Pick<SecretBindingView, 'source'>): string | null =>
  source.problem?.reason ?? null;

/** Whether a session may go without one that is given to it by default. The API checks it again. */
export const mayLeaveOut = ({ source }: Pick<SecretBindingView, 'source'>): boolean =>
  source.scope === 'personal' || !source.required;

/** In one sentence, which connections do not work. Null: all do. */
export function connectionTrouble(bindings: readonly Pick<SecretBindingView, 'source'>[]): string | null {
  const failing = new Map(
    bindings.flatMap(({ source }) => (source.problem ? [[source.id, source] as const] : [])),
  );
  const [first] = failing.values();
  if (!first?.problem) return null;
  return failing.size === 1
    ? `Connection “${first.name}” does not work: ${first.problem.reason}`
    : `${String(failing.size)} connections do not work`;
}

/** When a sign-in ends, for those that say so. Null where it is not known, or nobody signed in. */
export function signInEnd(
  signIn: Pick<AwsSignInView, 'status' | 'endsAt'> | null,
  now: number,
): { ended: boolean; text: string } | null {
  if (signIn?.status === 'ended') return { ended: true, text: 'sign-in expired' };
  if (signIn?.status !== 'signed_in' || signIn.endsAt === null) return null;
  const left = Date.parse(signIn.endsAt) - now;
  if (left <= 0) return { ended: true, text: 'sign-in expired' };
  const when = left < 60_000 ? 'within a minute' : formatRelative(signIn.endsAt, now);
  return { ended: false, text: `sign-in expires ${when}` };
}

export function sourcePlace({ config }: Pick<SecretSourceView, 'config'>): string | null {
  if (config.kind === 'vault') {
    const { engine, mount, path, address } = config;
    return path === undefined || engine === 'none'
      ? address
      : `${engine === 'kv2' ? `${mount}/` : ''}${path}`;
  }
  if (config.kind === 'vpn_wireguard') return config.endpoint;
  if (config.kind === 'aws_sso') {
    const { accountId, accountName, roleName, startUrl } = config;
    return roleName === undefined ? startUrl : `${accountName ?? accountId ?? ''} / ${roleName}`;
  }
  return config.kind === 'aws_role' ? config.roleArn : null;
}

/** The API has no code for this, so the sentence that it puts into a failed turn is recognised. */
const FAILED_SOURCE = /^The connection "(.+)" cannot be used: ([\s\S]+)$/;
export function failedSource(error: string): { name: string; why: string } | null {
  const [, name, why] = FAILED_SOURCE.exec(error) ?? [];
  return name === undefined || why === undefined ? null : { name, why };
}
