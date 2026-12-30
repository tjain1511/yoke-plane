import { PlanLimits } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { getHarnessAdapter, LimitsUnavailableError, type VendorFetch } from './index.ts';
// Made up in the shape that Codex 0.179.0 reads: the CLI itself took it from a stand-in for its server.
import usage from './testing/fixtures/codex-usage.json' with { type: 'json' };

const LOGIN = JSON.stringify({
  auth_mode: 'chatgpt',
  tokens: {
    access_token: 'synthetic-access',
    refresh_token: 'synthetic-refresh',
    account_id: 'synthetic-account',
  },
});

function vendor(answer: () => Response) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetch: VendorFetch = (url, init) => {
    asked.push({ url, init });
    return Promise.resolve(answer());
  };
  return { asked, fetch };
}
const read = (kind: string, login: string, fetch: VendorFetch) => {
  const adapter = getHarnessAdapter(kind);
  if (!adapter.readLimits) throw new Error(`${kind} cannot read limits`);
  return adapter.readLimits(login, fetch);
};
const refusal = async (login: string, answer: () => Response) => {
  const error: unknown = await read('codex', login, vendor(answer).fetch).catch((thrown: unknown) => thrown);
  if (!(error instanceof LimitsUnavailableError)) throw new Error('it did not refuse');
  expect(error.message).not.toMatch(/synthetic/);
  return error.reason;
};

describe('the limits of a plan, asked of the vendor of Codex', () => {
  it('are named as in the reports of turns', async () => {
    const { asked, fetch } = vendor(() => Response.json(usage));
    const limits = PlanLimits.strict().parse(await read('codex', LOGIN, fetch));
    expect(limits).toEqual({
      plan: 'plus',
      windows: [
        {
          ...{ id: 'codex/300', scope: null, minutes: 300, usedPercent: 42 },
          resetsAt: '2026-12-30T06:20:00.000Z',
        },
        {
          ...{ id: 'codex/10080', scope: null, minutes: 10_080, usedPercent: 7 },
          resetsAt: '2026-12-31T05:20:00.000Z',
        },
        {
          ...{ id: 'codex_astra/10080', scope: 'GPT-6 Astra', minutes: 10_080, usedPercent: 3 },
          resetsAt: '2026-12-31T05:20:00.000Z',
        },
      ],
    });
    expect(asked.map(({ url }) => url)).toEqual(['https://chatgpt.com/backend-api/wham/usage']);
    const headers = new Headers(asked[0]?.init.headers);
    expect(headers.get('authorization')).toBe('Bearer synthetic-access');
    expect(headers.get('chatgpt-account-id')).toBe('synthetic-account');
    expect(asked[0]?.init).toMatchObject({ method: 'GET', redirect: 'manual' });
    // What could renew the login stays here.
    expect(JSON.stringify([...headers])).not.toContain('synthetic-refresh');
  });

  it('are unavailable when the login is refused, or is none for ChatGPT', async () => {
    const refused = (status: number) => () => Response.json({ detail: 'synthetic' }, { status });
    expect(await refusal(LOGIN, refused(401))).toBe('login_refused');
    expect(await refusal(LOGIN, refused(403))).toBe('login_refused');
    const { asked, fetch } = vendor(() => Response.json(usage));
    for (const login of ['{"OPENAI_API_KEY":"synthetic"}', 'synthetic', '{"tokens":{"access_token":""}}']) {
      await expect(read('codex', login, fetch)).rejects.toMatchObject({ reason: 'login_refused' });
    }
    expect(asked).toEqual([]);
  });

  it.each([
    ['a page of a proxy', () => new Response('<html>synthetic', { status: 403 })],
    ['too many requests', () => Response.json({}, { status: 429 })],
    ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://example.test' } })],
    ['no JSON', () => new Response('synthetic', { headers: { 'content-type': 'application/json' } })],
    ['another shape', () => Response.json({ rate_limit: { primary_window: { used: 1 } } })],
    ['no limit', () => Response.json({ plan_type: 'plus', rate_limit: null })],
  ])('are unavailable after %s', async (_name, answer) => {
    expect(await refusal(LOGIN, answer)).toBe('unavailable');
  });
});

it('only harnesses whose stored login can read the limits say that they can', () => {
  const able = ['fake', 'claude-code', 'codex', 'antigravity'].filter(
    (kind) => getHarnessAdapter(kind).readLimits !== undefined,
  );
  expect(able).toEqual(['fake', 'codex']);
  // With the program of the vendor, in the sign-in service.
  expect('readLimitsWithCli' in getHarnessAdapter('antigravity')).toBe(true);
});

it('the fake harness answers what its login says', async () => {
  const { asked, fetch } = vendor(() => Response.error());
  expect(await read('fake', 'synthetic-live-42-7', fetch)).toMatchObject({
    plan: 'fake-plus',
    windows: [
      { id: 'five_hour', usedPercent: 42 },
      { id: 'seven_day', usedPercent: 7 },
    ],
  });
  await expect(read('fake', 'synthetic-credential', fetch)).rejects.toMatchObject({ reason: 'unavailable' });
  expect(asked).toEqual([]);
});
