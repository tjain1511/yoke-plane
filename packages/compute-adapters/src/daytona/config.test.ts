import { DaytonaProviderConfig } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { DaytonaConfig } from './config.ts';

const full = {
  region: 'us',
  image: 'example/agent:1',
  cpu: 2,
  memoryMib: 4096,
  diskMib: 8192,
  desktop: 'always',
  harnesses: [
    { kind: 'claude-code', version: '2.1.0' },
    { kind: 'codex', version: '0.99.0-alpha.1' },
    { kind: 'antigravity', version: '1.6.6' },
  ],
};

describe('what users may set in the API', () => {
  it('means the same to the adapter', () => {
    expect(Object.keys(DaytonaProviderConfig.shape).sort()).toEqual(Object.keys(full).sort());
    const accepted = DaytonaProviderConfig.parse(full);
    expect(accepted).toEqual(full);
    expect(DaytonaConfig.parse(accepted)).toMatchObject(full);
    expect(DaytonaConfig.safeParse(DaytonaProviderConfig.parse({})).success).toBe(true);
  });

  it.each([
    { cpu: 0 },
    { memoryMib: 0.5 },
    { diskMib: -1 },
    { region: '' },
    { image: '' },
    { harnesses: [{ kind: 'codex', version: 'latest' }] },
    { harnesses: [{ kind: 'fake', version: '1.0.0' }] },
    { unknown: true },
  ])('is refused where the adapter refuses it: %o', (config) => {
    expect(DaytonaProviderConfig.safeParse(config).success).toBe(false);
    expect(DaytonaConfig.safeParse(config).success).toBe(false);
  });

  it('does not include where the API key is sent', () => {
    expect(DaytonaProviderConfig.safeParse({ baseUrl: 'https://example.test' }).success).toBe(false);
    expect(DaytonaProviderConfig.safeParse({ apiKeyEnv: 'DAYTONA_API_KEY' }).success).toBe(false);
  });
});
