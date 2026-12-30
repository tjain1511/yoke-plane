import {
  AssumeRoleCommand,
  AssumeRoleWithWebIdentityCommand,
  type Credentials,
  STSClient,
  STSServiceException,
} from '@aws-sdk/client-sts';
import type { SecretSourceConfig } from '@yoke/contracts';
import { identitySubject } from '../identity.ts';
import { SourceError } from './errors.ts';
import type { SecretSource, SourceDeps, SourceUse, SourceValues } from './source.ts';

type AwsRoleConfig = Extract<SecretSourceConfig, { kind: 'aws_role' }>;

/** The fields of an `aws_role` source, named as AWS SDKs read them. */
export const AWS_FIELDS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'] as const;

/** The shortest that AWS allows. For a check, whose keys nobody gets. */
const SHORTEST_SECONDS = 900;
const REQUEST_TIMEOUT_MS = 5_000;

/** Refusals that name a cause which an admin can mend. */
const REFUSALS: Partial<Record<string, string>> = {
  AccessDenied: 'AWS does not allow these keys to assume the role, or the external ID is wrong',
  InvalidClientTokenId: 'AWS does not know the access key',
  SignatureDoesNotMatch: 'the secret access key is wrong',
  ExpiredToken: 'the access key has expired',
  RegionDisabledException: 'the region is not enabled for this account',
  MalformedPolicyDocument: 'AWS does not accept the session policy',
  PackedPolicyTooLarge: 'the session policy is too long for AWS',
  ValidationError: 'AWS refused the settings; the duration may be longer than the role allows',
};
const IDENTITY_REFUSALS: typeof REFUSALS = {
  ...REFUSALS,
  AccessDenied:
    'the trust policy of the role does not allow this connection, or does not allow its keys to be tagged',
  InvalidIdentityToken: 'the AWS account does not know this installation as an identity provider',
  IDPCommunicationError: 'AWS cannot reach the address of this installation',
};

/** Short-lived keys of an AWS role. Without a credential AWS is shown an identity token instead. */
export function createAwsRoleSource(
  config: AwsRoleConfig,
  credential: { accessKeyId: string; secretAccessKey: string } | undefined,
  use: SourceUse,
  { stsEndpoint, signal, identity, maxSeconds }: SourceDeps,
): SecretSource {
  const { region, roleArn, externalId, sessionPolicy } = config;
  const sessionName = config.sessionName
    .replaceAll('{sessionId}', use.sessionId)
    .replaceAll('{userId}', use.userId);
  const tags = {
    'yoke:organization': use.organizationId,
    'yoke:project': use.projectId,
    'yoke:user': use.userId,
    'yoke:session': use.sessionId,
  };

  const askWithKeys = (client: STSClient, seconds: number) =>
    client.send(
      new AssumeRoleCommand({
        RoleArn: roleArn,
        RoleSessionName: sessionName,
        DurationSeconds: seconds,
        ...(externalId !== undefined && { ExternalId: externalId }),
        ...(sessionPolicy !== undefined && { Policy: sessionPolicy }),
        ...(config.sessionTags && { Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) }),
      }),
      { abortSignal: signal },
    );
  const askWithIdentity = async (client: STSClient, seconds: number) =>
    client.send(
      new AssumeRoleWithWebIdentityCommand({
        RoleArn: roleArn,
        RoleSessionName: sessionName,
        DurationSeconds: seconds,
        WebIdentityToken: await identity.issue({
          subject: identitySubject(use),
          audience: config.audience,
          // The tags are a part of the token here.
          claims: config.sessionTags
            ? {
                'https://aws.amazon.com/tags': {
                  principal_tags: Object.fromEntries(
                    Object.entries(tags).map(([name, value]) => [name, [value]]),
                  ),
                },
              }
            : {},
        }),
        ...(sessionPolicy !== undefined && { Policy: sessionPolicy }),
      }),
      { abortSignal: signal },
    );

  async function assume(seconds: number): Promise<SourceValues> {
    const client = new STSClient({
      region,
      // Always these: the SDK would otherwise look for some of this process. An identity token is not signed.
      credentials: credential ? { ...credential } : { accessKeyId: 'none', secretAccessKey: 'none' },
      maxAttempts: 2,
      requestHandler: { connectionTimeout: REQUEST_TIMEOUT_MS, requestTimeout: REQUEST_TIMEOUT_MS },
      ...(stsEndpoint !== undefined && { endpoint: stsEndpoint }),
    });
    try {
      const { Credentials: keys } = credential
        ? await askWithKeys(client, seconds)
        : await askWithIdentity(client, seconds);
      return awsValues(keys);
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (error instanceof STSServiceException) {
        const refusals = credential ? REFUSALS : IDENTITY_REFUSALS;
        throw new SourceError(refusals[error.name] ?? 'AWS refused to give keys for the role');
      }
      throw new SourceError('AWS did not answer');
    } finally {
      client.destroy();
    }
  }

  return {
    resolve: () => assume(Math.max(SHORTEST_SECONDS, Math.min(config.durationSeconds, maxSeconds))),
    check: async () => {
      await assume(SHORTEST_SECONDS);
    },
  };
}

function awsValues(keys: Credentials | undefined): SourceValues {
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
}
