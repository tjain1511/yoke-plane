import { AssumeRoleCommand, STSClient, STSServiceException } from '@aws-sdk/client-sts';
import type { SecretSourceConfig } from '@yoke/contracts';
import { SourceError } from './errors.ts';
import type { SecretSource, SourceDeps, SourceUse, SourceValues } from './source.ts';

type AwsRoleConfig = Extract<SecretSourceConfig, { kind: 'aws_role' }>;

/** The fields of an `aws_role` source, named as AWS SDKs read them. */
export const AWS_FIELDS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'] as const;

/** The shortest that AWS allows. For a check, whose keys nobody gets. */
const CHECK_SECONDS = 900;
const REQUEST_TIMEOUT_MS = 5_000;

/** Refusals that name a cause which an admin can mend. */
const REFUSALS: Partial<Record<string, string>> = {
  AccessDenied: 'AWS does not allow these keys to assume the role, or the external ID is wrong',
  InvalidClientTokenId: 'AWS does not know the access key',
  SignatureDoesNotMatch: 'the secret access key is wrong',
  ExpiredToken: 'the access key has expired',
  RegionDisabledException: 'the region is not enabled for this account',
  ValidationError: 'AWS refused the settings; the duration may be longer than the role allows',
};

/** Short-lived keys of an AWS role. */
export function createAwsRoleSource(
  config: AwsRoleConfig,
  credential: { accessKeyId: string; secretAccessKey: string },
  use: SourceUse,
  { stsEndpoint, signal }: SourceDeps,
): SecretSource {
  const { region, roleArn, externalId } = config;
  const sessionName = config.sessionName
    .replaceAll('{sessionId}', use.sessionId)
    .replaceAll('{userId}', use.userId);

  async function assume(seconds: number): Promise<SourceValues> {
    // Always these keys: the SDK would otherwise look for some of this process.
    const client = new STSClient({
      region,
      credentials: { ...credential },
      maxAttempts: 2,
      requestHandler: { connectionTimeout: REQUEST_TIMEOUT_MS, requestTimeout: REQUEST_TIMEOUT_MS },
      ...(stsEndpoint !== undefined && { endpoint: stsEndpoint }),
    });
    try {
      const command = new AssumeRoleCommand({
        RoleArn: roleArn,
        RoleSessionName: sessionName,
        DurationSeconds: seconds,
        ...(externalId !== undefined && { ExternalId: externalId }),
      });
      const { Credentials: keys } = await client.send(command, { abortSignal: signal });
      if (!keys?.AccessKeyId || !keys.SecretAccessKey || !keys.SessionToken) {
        throw new SourceError('AWS answered without keys');
      }
      return {
        values: {
          AWS_ACCESS_KEY_ID: keys.AccessKeyId,
          AWS_SECRET_ACCESS_KEY: keys.SecretAccessKey,
          AWS_SESSION_TOKEN: keys.SessionToken,
        },
        expiresAt: keys.Expiration ?? null,
      };
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (error instanceof STSServiceException) {
        throw new SourceError(REFUSALS[error.name] ?? 'AWS refused to give keys for the role');
      }
      throw new SourceError('AWS did not answer');
    } finally {
      client.destroy();
    }
  }

  return {
    resolve: () => assume(config.durationSeconds),
    check: async () => {
      await assume(CHECK_SECONDS);
    },
  };
}
