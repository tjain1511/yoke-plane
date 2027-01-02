import type { ProviderProfile } from '@yoke/db';
import { describe, expect, it } from 'vitest';
import { type CredentialResolver, environmentCredentials, withFallback } from './credentials.ts';

const tenant = { organizationId: 'o1' };
const profile = (
  config: ProviderProfile['config'],
  credentialSecretId: string | null = null,
): ProviderProfile => ({
  id: 'p1',
  kind: 'daytona',
  name: 'Daytona',
  note: null,
  projectId: null,
  disabled: false,
  removed: false,
  currentVersion: 1,
  versionId: 'v1',
  version: 1,
  config,
  capabilities: {},
  credentialSecretId,
  createdAt: new Date(0),
  validatedAt: null,
  checkedAt: null,
  problems: [],
});
const resolver = environmentCredentials({
  env: { DAYTONA_API_KEY: 'synthetic-key', DATABASE_URL: 'synthetic-url' },
  allowed: ['DAYTONA_API_KEY', 'UNSET_KEY'],
});

describe('environmentCredentials', () => {
  it('reads the variables a profile names', async () => {
    const config = { apiKeyEnv: 'DAYTONA_API_KEY', region: 'us', otherEnv: 'UNSET_KEY' };
    expect(await resolver.resolve(tenant, profile(config), 'provider.use')).toEqual({
      apiKey: 'synthetic-key',
    });
  });

  it('never hands out a variable that is not allowed', async () => {
    expect(await resolver.resolve(tenant, profile({ apiKeyEnv: 'DATABASE_URL' }), 'provider.use')).toEqual(
      {},
    );
  });
});

it('prefers stored credentials to the environment', async () => {
  const stored: CredentialResolver = { resolve: () => Promise.resolve({ apiKey: 'stored' }) };
  const both = withFallback(stored, resolver);
  const config = { apiKeyEnv: 'DAYTONA_API_KEY' };
  expect(await both.resolve(tenant, profile(config, 's1'), 'provider.use')).toEqual({ apiKey: 'stored' });
  expect(await both.resolve(tenant, profile(config), 'provider.use')).toEqual({ apiKey: 'synthetic-key' });
});
