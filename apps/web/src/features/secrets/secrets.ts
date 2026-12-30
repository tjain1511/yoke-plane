import {
  deliveredVariables,
  type SecretBindingView,
  type SecretDelivery,
  type SecretSourceKind,
  type SecretSourceView,
} from '@yoke/contracts';

export const SOURCE_NAMES: Record<SecretSourceKind, string> = {
  static: 'Fixed value',
  vault: 'HashiCorp Vault',
  aws_role: 'AWS role',
  vpn_wireguard: 'Private network',
};

export const SOURCE_DESCRIPTIONS: Record<SecretSourceKind, string> = {
  static: 'One value that you enter here, such as a token.',
  vault: 'Secrets and new credentials from your Vault, or a short-lived token for it.',
  aws_role: 'Temporary keys of a role in your AWS account, made for every turn.',
  vpn_wireguard: 'Machines join your network over WireGuard, and reach only the ranges that you name.',
};

/** What everybody who gives a value to a session has to know (decision 0017). */
export const EXPOSURE =
  'Values are read anew for every turn. Anything that runs in the machine during a turn can read them, the agent included.';

export const AWS_KEYS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'] as const;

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

/** Why the next turn of a session with this binding would fail, or null. */
export const bindingProblem = ({ source }: Pick<SecretBindingView, 'source'>): string | null =>
  source.status === 'disabled' ? 'the source is disabled' : null;

export function sourcePlace({ config }: Pick<SecretSourceView, 'config'>): string | null {
  if (config.kind === 'vault') {
    const { engine, mount, path, address } = config;
    return path === undefined || engine === 'none'
      ? address
      : `${engine === 'kv2' ? `${mount}/` : ''}${path}`;
  }
  if (config.kind === 'vpn_wireguard') return config.endpoint;
  return config.kind === 'aws_role' ? config.roleArn : null;
}

/** The API has no code for this, so the sentence that it puts into a failed turn is recognised. */
const FAILED_SOURCE = /^The connection "(.+)" cannot be used: ([\s\S]+)$/;
export function failedSource(error: string): { name: string; why: string } | null {
  const [, name, why] = FAILED_SOURCE.exec(error) ?? [];
  return name === undefined || why === undefined ? null : { name, why };
}
