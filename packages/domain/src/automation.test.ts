import { TokenScope } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import {
  classifyAccountFailure,
  coolingSeconds,
  type PoolCandidate,
  restUntil,
  selectAccount,
} from './account-pools.ts';
import { deliveryDelaySeconds } from './event-delivery.ts';
import {
  conversationKey,
  MAX_RENDERED_CHARS,
  MAX_VALUE_CHARS,
  payloadExcerpt,
  renderTemplate,
  templateProblem,
} from './payload-template.ts';
import { allows, can, canAccessSession, PERMISSIONS } from './permissions.ts';

const now = new Date('2026-01-01T12:00:00Z');
const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

describe('scopes of an API token', () => {
  it('are permissions, and leave administration out', () => {
    expect(TokenScope.options.filter((scope) => !(PERMISSIONS as readonly string[]).includes(scope))).toEqual(
      [],
    );
    const administration = PERMISSIONS.filter((permission) => /manage|write/.test(permission));
    expect(
      administration.filter((permission) => (TokenScope.options as string[]).includes(permission)),
    ).toEqual([]);
  });

  it('narrow a role and never widen it', () => {
    const scopes = new Set(['session.create', 'audit.read'] as const);
    expect(allows({ role: 'member', scopes }, 'session.create')).toBe(true);
    expect(allows({ role: 'member', scopes }, 'session.message')).toBe(false);
    expect(allows({ role: 'member', scopes }, 'audit.read')).toBe(false);
    expect(allows({ role: 'viewer', scopes }, 'session.create')).toBe(false);
    for (const permission of PERMISSIONS) {
      expect(allows({ role: 'admin' }, permission)).toBe(can('admin', permission));
    }
  });

  it('hold for sessions, and so does the project', () => {
    const session = { ownerUserId: 'u1', projectId: 'p1' };
    const actor = { userId: 'u1', role: 'member', scopes: new Set(['session.read_own'] as const) } as const;
    expect(canAccessSession(actor, session, false)).toBe(true);
    expect(canAccessSession(actor, session, 'session.message')).toBe(false);
    expect(canAccessSession({ ...actor, onlyProjectId: 'p2' }, session, false)).toBe(false);
    expect(canAccessSession({ ...actor, onlyProjectId: 'p1' }, session, false)).toBe(true);
  });
});

describe('account pools', () => {
  const account = (id: string, extra: Partial<PoolCandidate> = {}): PoolCandidate => ({
    id,
    revoked: false,
    coolingUntil: null,
    activeSessions: 0,
    lastAssignedAt: null,
    ...extra,
  });
  const chosen = (...accounts: PoolCandidate[]) => {
    const result = selectAccount(accounts, 2, now);
    return result.ok ? result.value.id : result.error;
  };

  it('give out the account that waited longest', () => {
    expect(chosen(account('b'), account('a'))).toBe('a');
    expect(chosen(account('a', { lastAssignedAt: minutes(-1) }), account('b'))).toBe('b');
    expect(
      chosen(account('a', { lastAssignedAt: minutes(-1) }), account('b', { lastAssignedAt: minutes(-2) })),
    ).toBe('b');
  });

  it('leave out what is revoked, resting or busy, and come back', () => {
    const resting = account('a', { coolingUntil: minutes(1) });
    expect(chosen(resting, account('b'))).toBe('b');
    expect(chosen(account('a', { coolingUntil: now }))).toBe('a');
    expect(chosen(account('a', { revoked: true }), account('b', { activeSessions: 2 }), resting)).toEqual({
      revoked: 1,
      busy: 1,
      cooling: 1,
      retryAt: minutes(1),
    });
    expect(chosen()).toEqual({ revoked: 0, busy: 0, cooling: 0, retryAt: null });
  });

  it('let an account rest longer after each failure, up to an hour', () => {
    expect([1, 2, 3, 7, 100].map((failures) => coolingSeconds('rate_limit', failures))).toEqual([
      60, 120, 240, 3_600, 3_600,
    ]);
    expect(coolingSeconds('authentication', 1)).toBe(300);
  });

  it('rests until its limit resets when that is known, and for a while otherwise', () => {
    const until = (resetsAt: Date | null, reason: 'rate_limit' | 'authentication' = 'rate_limit') =>
      (restUntil({ reason, failures: 2, resetsAt, now }).getTime() - now.getTime()) / 60_000;
    expect(until(minutes(120))).toBe(121);
    expect(until(null)).toBe(2);
    // In the past, further away than any limit, or not about a limit at all.
    expect(until(minutes(-1))).toBe(2);
    expect(until(minutes(60 * 24 * 40))).toBe(2);
    expect(until(minutes(120), 'authentication')).toBe(10);
  });

  it.each([
    ['API Error: 401 {"type":"error","error":{"type":"authentication_error"}}', 'authentication'],
    ['Incorrect API key provided: sk-...', 'authentication'],
    ['invalid x-api-key', 'authentication'],
    ['API key not valid. Please pass a valid API key.', 'authentication'],
    ['unexpected status 401 Unauthorized', 'authentication'],
    ['rate_limit_error: this request would exceed your limit', 'rate_limit'],
    ['exceeded retry limit, last status: 429 Too Many Requests', 'rate_limit'],
    ['Rate limit reached for the model', 'rate_limit'],
    ['You exceeded your current quota (insufficient_quota)', 'rate_limit'],
    // Failures that say nothing about the account.
    ['boom', null],
    ['Overloaded', null],
    ['tests failed at line 429', null],
    ['the server answered 401', null],
    ['please add a rate limiter to the api', null],
    ['machine_lost', null],
  ])('tell from an error whether the account is to blame: %s', (error, reason) => {
    expect(classifyAccountFailure(error)).toBe(reason);
  });
});

describe('templates over a payload', () => {
  const payload = {
    issue: { number: 7, title: 'Broken {{secret}}', labels: ['a', 'b'] },
    on: true,
    none: null,
  };
  const render = (template: string, from: unknown = payload) => {
    const result = renderTemplate(template, from);
    return result.ok ? result.value : result;
  };

  it('insert values as text, once', () => {
    expect(render('#{{issue.number}} {{ issue.title }} {{issue.labels.1}} {{on}}')).toBe(
      '#7 Broken {{secret}} b true',
    );
    expect(render('{{issue.labels}}{{none}}{{not.there}}')).toBe('["a","b"]');
  });

  it('reach only what the payload holds', () => {
    expect(render('x{{constructor.name}}{{issue.__proto__}}{{issue.title.length}}')).toBe('x');
  });

  it('are limited in size', () => {
    expect(render('{{a}}', { a: 'x'.repeat(MAX_VALUE_CHARS + 5) })).toHaveLength(MAX_VALUE_CHARS);
    const many = Array.from({ length: MAX_RENDERED_CHARS / MAX_VALUE_CHARS + 1 }, () => '{{a}}').join('');
    expect(render(many, { a: 'x'.repeat(MAX_VALUE_CHARS) })).toEqual({ ok: false, error: 'too_long' });
    expect(render('{{a}}', {})).toEqual({ ok: false, error: 'empty' });
  });

  it('refuse everything that is not a path', () => {
    expect(templateProblem('Fix {{issue.number}} in {plain} braces')).toBeNull();
    for (const template of ['{{#if a}}', '{{a b}}', '{{a[0]}}', '{{', '{{a.}}']) {
      expect(templateProblem(template), template).not.toBeNull();
    }
  });

  it('take a short text or a number as the key of a conversation', () => {
    expect(conversationKey(payload, 'issue.number')).toBe('7');
    expect(conversationKey({ k: 'x'.repeat(201) }, 'k')).toBeNull();
    for (const path of ['issue', 'none', 'on', 'not.there'])
      expect(conversationKey(payload, path)).toBeNull();
  });

  it('are kept as an excerpt without credentials', () => {
    const excerpt = payloadExcerpt({
      user: 'ann',
      api_key: 'synthetic-1',
      nested: { password: { deep: 'synthetic-2' } },
      note: 'use Bearer synthetic-token-3 or ghp_syntheticsynthetic4',
      url: 'https://ann:synthetic-5@example.test/',
      long: 'y'.repeat(9_000),
    });
    expect(excerpt).toContain('"user":"ann"');
    expect(excerpt).not.toContain('synthetic');
    expect(excerpt.length).toBeLessThanOrEqual(2_000);
  });
});

it('waits longer after each failed delivery, with jitter', () => {
  expect([1, 2, 3, 20].map((attempts) => deliveryDelaySeconds(attempts, 0))).toEqual([10, 20, 40, 3_600]);
  expect(deliveryDelaySeconds(1, 1)).toBe(15);
});
