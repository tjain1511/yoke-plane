import { describe, expect, it } from 'vitest';
import { ComputeNotAllowedError } from './errors.ts';
import { type ComputeAdapterOptions, getComputeAdapter } from './registry.ts';

const PUBLIC = {
  YOKE_CONTROL_PLANE_URL: 'https://yoke.example.com',
  YOKE_GATEWAY_URL: 'https://yoke.example.com/gateway',
};
const INSIDE = { YOKE_CONTROL_PLANE_URL: 'http://api:8080', YOKE_GATEWAY_URL: 'http://gateway:8090' };
// Without credentials, so that a check that gets as far as the provider's settings ends there.
const ctx = (kind: string) => ({ profile: { id: 'p', kind, config: {} }, credentials: {} });
const request = { machineKey: 's:1', lifetimeDeadlineAt: new Date() };

const problemsOf = (make: () => unknown): readonly string[] => {
  try {
    make();
  } catch (error) {
    if (error instanceof ComputeNotAllowedError) return error.problems;
    throw error;
  }
  throw new Error('nothing was refused');
};

describe.each(['daytona', 'aws-ec2', 'railway'])('an installation with %s', (kind) => {
  const settings = { platformId: 'test' };
  const open = (options: ComputeAdapterOptions) =>
    getComputeAdapter(kind, { daytona: settings, ec2: settings, railway: settings, ...options });

  it('says which addresses machines cannot reach, before it makes one', async () => {
    const adapter = open({ machineAddresses: { ...PUBLIC, YOKE_GATEWAY_URL: 'http://localhost:8090' } });
    const checked = await adapter.validateProfile(ctx(kind));
    expect(checked).toEqual({
      ok: false,
      problems: [expect.stringMatching(/YOKE_GATEWAY_URL \(localhost:8090\).*docs\/development\/hosted\.md/)],
    });
    expect(JSON.stringify(checked)).not.toContain('YOKE_CONTROL_PLANE_URL');
    await expect(open({ machineAddresses: INSIDE }).create(ctx(kind), request)).rejects.toThrow(
      /YOKE_CONTROL_PLANE_URL \(api:8080\), YOKE_GATEWAY_URL \(gateway:8090\)/,
    );
  });

  it('leaves the check to the provider when they are public', async () => {
    const checked = await open({ machineAddresses: PUBLIC }).validateProfile(ctx(kind));
    expect(checked.ok).toBe(false);
    expect(JSON.stringify(checked)).not.toContain('YOKE_');
  });

  it('says that the platform ID is missing, together with the addresses', () => {
    const none = { daytona: {}, ec2: {}, railway: {} };
    expect(problemsOf(() => open({ ...none, machineAddresses: PUBLIC }))).toEqual([
      expect.stringMatching(/YOKE_PLATFORM_ID is not set.*the api and the worker/),
    ]);
    expect(problemsOf(() => open({ ...none, machineAddresses: INSIDE }))).toHaveLength(2);
  });

  it('refuses when nobody said what the addresses are', async () => {
    expect(await open({}).validateProfile(ctx(kind))).toMatchObject({ ok: false });
  });
});
