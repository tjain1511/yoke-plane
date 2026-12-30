import { EC2Client, EC2ServiceException } from '@aws-sdk/client-ec2';
import { ComputeRejectedError, ComputeTimeoutError } from '../errors.ts';
import type { Ec2Credentials } from './config.ts';

export interface Ec2ClientOptions {
  region: string;
  credentials: Ec2Credentials;
  maxAttempts: number;
  callTimeoutMs?: number;
  /** For tests. */
  endpoint?: string | undefined;
}

/**
 * Everything the SDK would otherwise look up in the environment or in `~/.aws` is set here: it must act
 * for the profile, never for whoever runs this process.
 */
export const ec2Client = ({
  region,
  credentials,
  maxAttempts,
  callTimeoutMs = 30_000,
  endpoint,
}: Ec2ClientOptions): EC2Client =>
  new EC2Client({
    region,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      ...(credentials.sessionToken !== undefined && { sessionToken: credentials.sessionToken }),
    },
    // Repeats `InternalError`, which EC2 answers now and then, and throttled calls.
    maxAttempts,
    retryMode: 'standard',
    defaultsMode: 'standard',
    useDualstackEndpoint: false,
    useFipsEndpoint: false,
    ignoreConfiguredEndpointUrls: true,
    // Without `throwOnRequestTimeout` the SDK only warns, and waits for ever.
    requestHandler: {
      connectionTimeout: 5_000,
      requestTimeout: callTimeoutMs,
      throwOnRequestTimeout: true,
    },
    ...(endpoint !== undefined && { endpoint }),
  });

/** The code of an answer of EC2, for example `InvalidGroup.Duplicate`. */
export const codeOf = (error: unknown): string | undefined =>
  error instanceof EC2ServiceException ? error.name : undefined;

const BUSY = /Throttl|RequestLimitExceeded|TooManyRequests/;

/** Whether EC2 refused, or did not say what became of the call. */
export function mapError(error: unknown, what: string, credentials: Ec2Credentials): Error {
  if (error instanceof EC2ServiceException) {
    const { name, message, $metadata } = error;
    const text = clean(`EC2 ${what}: ${name}: ${message}`, credentials);
    const refused = ($metadata.httpStatusCode ?? 500) < 500 && !BUSY.test(name);
    return refused ? new ComputeRejectedError(text) : new ComputeTimeoutError(text);
  }
  // Only the code: a message may hold anything.
  const { code, name } = error as { code?: unknown; name?: unknown };
  return new ComputeTimeoutError(`EC2 ${what} did not answer: ${String(code ?? name)}`);
}

function clean(text: string, { accessKeyId, secretAccessKey, sessionToken }: Ec2Credentials): string {
  // Long, and of use only to whoever may decode it.
  let shown = text.replace(/\s*Encoded authorization failure message: \S+/, '');
  for (const value of [accessKeyId, secretAccessKey, sessionToken]) {
    if (value) shown = shown.replaceAll(value, '[redacted]');
  }
  return shown.slice(0, 600);
}
