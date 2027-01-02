import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface AwsProfile {
  /** What its processes need to find it. */
  env: Record<string, string>;
  remove: () => Promise<void>;
}

/** What programs can name when they want a profile and not the default. */
const PROFILE = 'yoke';

/**
 * What the AWS CLI and SDKs run when they need keys. It holds nothing: it asks the endpoint of the turn, whose
 * address and token are only in the environment of the turn, or the one for the whole machine, which are in a
 * file beside it.
 */
const HELPER = `import { readFileSync } from 'node:fs';
const refuse = (why) => {
  process.stderr.write('yoke: ' + why + '\\n');
  process.exit(1);
};
let { AWS_CONTAINER_CREDENTIALS_FULL_URI: url, AWS_CONTAINER_AUTHORIZATION_TOKEN: authorization } = process.env;
try {
  const endpoint = JSON.parse(readFileSync(new URL('endpoint.json', import.meta.url), 'utf8'));
  ({ url, token: authorization } = endpoint);
} catch {
  // The one of the turn.
}
if (!url || !authorization) refuse('AWS keys are only there during a turn');
try {
  const response = await fetch(url, { headers: { authorization } });
  const answer = await response.json();
  if (!response.ok) refuse(answer.error);
  const { AccessKeyId, SecretAccessKey, Token, Expiration } = answer;
  process.stdout.write(
    JSON.stringify({ Version: 1, AccessKeyId, SecretAccessKey, SessionToken: Token, Expiration }),
  );
} catch {
  refuse('the runtime of this session cannot be reached');
}
`;

/** In double quotes, which every SDK understands in this place. */
const quoted = (text: string): string => `"${text.replaceAll(/["\\]/g, '\\$&')}"`;

/**
 * Gives AWS programs a configuration file for one turn, or for a whole machine with its `endpoint`: the region, and a named profile. The keys are in
 * neither of its files.
 */
export async function writeAwsProfile(
  directory: string,
  {
    region,
    endpoint,
  }: {
    region?: string | undefined;
    /** Only on a file system in memory: whoever reads it can ask for keys. */
    endpoint?: { url: string; token: string };
  },
): Promise<AwsProfile> {
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const helper = join(directory, 'keys.mjs');
  const config = join(directory, 'config');
  const lines = [
    ...(region === undefined ? [] : [`region = ${region}`]),
    `credential_process = ${quoted(process.execPath)} ${quoted(helper)}`,
  ];
  const text = ['[default]', ...lines, '', `[profile ${PROFILE}]`, ...lines, ''].join('\n');
  await writeFile(helper, HELPER, { mode: 0o600 });
  await writeFile(config, text, { mode: 0o600 });
  if (endpoint) await writeFile(join(directory, 'endpoint.json'), JSON.stringify(endpoint), { mode: 0o600 });
  return {
    env: {
      AWS_CONFIG_FILE: config,
      ...(region !== undefined && { AWS_REGION: region, AWS_DEFAULT_REGION: region }),
    },
    remove: () => rm(directory, { recursive: true, force: true }),
  };
}
