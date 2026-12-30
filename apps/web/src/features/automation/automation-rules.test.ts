import { PROJECT_TOKEN_SCOPES, TokenScope } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/api-error.ts';
import { chosenAccount, explainExhausted, poolChoice } from './account-pools.ts';
import { checkSubscription, NEW_SUBSCRIPTION, redeliveryProblem } from './events.ts';
import { conversationKey, previewMessage, readSample, templateProblem } from './payload-template.ts';
import { SCOPE_GROUPS, scopeProblem, suggestedLifetime, usableScopes } from './tokens.ts';
import { checkWebhook, fieldOf, NEW_WEBHOOK } from './webhook-values.ts';
import { signingExample } from './webhooks.ts';

const ID = '00000000-0000-4000-8003-000000000001';

describe('scopes of a token', () => {
  it('offers every scope once', () => {
    expect(SCOPE_GROUPS.flatMap(({ scopes }) => scopes).sort()).toEqual([...TokenScope.options].sort());
  });

  it('explains what a role cannot have', () => {
    expect(scopeProblem('session.create', { role: 'viewer', projectId: '' })).toBe('needs the member role');
    expect(scopeProblem('audit.read', { role: 'member', projectId: '' })).toBe('needs the admin role');
    expect(scopeProblem('audit.read', { role: 'owner', projectId: '' })).toBeNull();
    expect(scopeProblem('org.read', { role: 'viewer', projectId: '' })).toBeNull();
  });

  it('leaves only scopes of a project to a token for one', () => {
    expect(scopeProblem('usage.read', { role: 'admin', projectId: ID })).toBe('not for a single project');
    expect(usableScopes(TokenScope.options, { role: 'owner', projectId: ID })).toEqual(PROJECT_TOKEN_SCOPES);
  });

  it('suggests a lifetime that the organization allows', () => {
    expect([null, 365, 90, 7].map(suggestedLifetime)).toEqual([90, 90, 90, 7]);
  });
});

describe('the preview of a message', () => {
  const payload = {
    issue: { number: 7, title: 'It is broken', labels: ['bug'], gone: null },
    items: [{ id: 3 }],
  };

  it('puts values where the braces are, as the API does', () => {
    expect(
      previewMessage('{{ issue.number }}: {{issue.title}} {{items.0.id}} {{issue.labels}}', payload),
    ).toEqual({ message: '7: It is broken 3 ["bug"]', missing: [], shortened: [], problem: null });
  });

  it('names what the sample does not have, once', () => {
    expect(previewMessage('a{{x.y}}b{{x.y}}{{issue.gone}}{{issue.toString}}', payload)).toMatchObject({
      message: 'ab',
      missing: ['x.y', 'issue.gone', 'issue.toString'],
    });
  });

  it('does not read a placeholder that came with a value', () => {
    expect(previewMessage('{{a}}', { a: '{{b}}', b: 'secret' }).message).toBe('{{b}}');
  });

  it('cuts long values, and says when a delivery would be refused', () => {
    const long = { text: 'x'.repeat(10_001) };
    const cut = previewMessage('{{text}}', long);
    expect(cut.message).toHaveLength(10_000);
    expect(cut.shortened).toEqual(['text']);
    expect(previewMessage('{{text}}'.repeat(11), long).problem).toMatch(/too long/);
    expect(previewMessage(' {{nothing}} ', long).problem).toMatch(/empty/);
  });

  it('refuses logic', () => {
    expect(templateProblem('Hello {{a.b}} and {{ c }}')).toBeNull();
    for (const template of ['{{#if a}}x{{/if}}', '{{a | upper}}', '{{a', 'a}}', '{{}}']) {
      expect(templateProblem(template)).toMatch(/Only/);
    }
  });

  it('takes only JSON objects and lists as a sample', () => {
    expect(readSample('{')).toEqual({ ok: false, problem: 'This is not valid JSON.' });
    expect(readSample('7')).toMatchObject({ ok: false });
    expect(readSample('[1]')).toEqual({ ok: true, payload: [1] });
  });

  it('finds the key of a conversation', () => {
    expect(conversationKey(payload, 'issue.number')).toBe('7');
    expect(conversationKey(payload, 'issue.labels')).toBeNull();
    expect(conversationKey({ a: '' }, 'a')).toBeNull();
    expect(conversationKey({ a: 'x'.repeat(201) }, 'a')).toBeNull();
  });
});

describe('the values of a webhook', () => {
  const filled = {
    ...NEW_WEBHOOK,
    name: 'Issues',
    projectId: ID,
    harness: 'claude-code' as const,
    account: poolChoice(ID),
    promptTemplate: 'Look at {{issue.title}}',
  };

  it('becomes a request with either an account or a pool', () => {
    expect(checkWebhook(filled, { needsAccount: true })).toMatchObject({
      ok: true,
      input: { harnessAccountPoolId: ID, harnessAccountId: null, conversationKeyPath: null },
    });
    expect(checkWebhook({ ...filled, account: ID }, { needsAccount: true })).toMatchObject({
      ok: true,
      input: { harnessAccountPoolId: null, harnessAccountId: ID },
    });
    expect(chosenAccount('')).toEqual({});
  });

  it('says what is missing, next to the field', () => {
    const checked = checkWebhook(
      { ...NEW_WEBHOOK, mode: 'message_to_session_by_key', rateLimitPerMinute: 'many' },
      { needsAccount: true },
    );
    expect(checked.ok ? [] : Object.keys(checked.problems).sort()).toEqual([
      'account',
      'conversationKeyPath',
      'harness',
      'name',
      'projectId',
      'promptTemplate',
      'rateLimitPerMinute',
    ]);
  });

  it('forgets a key path that the mode does not use', () => {
    expect(
      checkWebhook({ ...filled, conversationKeyPath: 'not a path' }, { needsAccount: true }),
    ).toMatchObject({
      ok: true,
      input: { conversationKeyPath: null },
    });
  });

  it('knows which field a problem of the API belongs to', () => {
    expect(['harnessAccountPoolId', 'connectorIds.0', 'secret'].map(fieldOf)).toEqual([
      'account',
      'connectorIds',
      null,
    ]);
  });

  it.each([
    ['yoke_v1', 'Yoke-Signature: t=$T,v1=$SIGNATURE'],
    ['github', 'X-Hub-Signature-256: sha256=$SIGNATURE'],
  ] as const)('shows how to sign for %s, without a secret', (scheme, header) => {
    const example = signingExample('https://yoke.example.test/hooks/v1/1', scheme, 'x-id');
    expect(example).toContain(header);
    expect(example).toContain("'x-id: issue-7-opened'");
    expect(example).toContain('SECRET=whsec_…');
  });
});

describe('the values of a subscription', () => {
  it('asks for a name, an address and events', () => {
    const checked = checkSubscription({ ...NEW_SUBSCRIPTION, url: 'example.com' });
    expect(checked.ok ? [] : Object.keys(checked.problems).sort()).toEqual(['eventTypes', 'name', 'url']);
  });

  it('says why a delivery cannot be sent again', () => {
    expect(redeliveryProblem({ status: 'pending' }, { enabled: true })).toMatch(/still/);
    expect(redeliveryProblem({ status: 'failed' }, { enabled: false })).toMatch(/Enable/);
    expect(redeliveryProblem({ status: 'delivered' }, { enabled: true })).toBeNull();
  });
});

describe('an exhausted pool', () => {
  const refused = (details: Record<string, unknown>) =>
    explainExhausted(new ApiError('account_pool_exhausted', 'x', 429, details));

  it('says why and when it goes on', () => {
    expect(refused({ revoked: 0, cooling: 1, busy: 2, retryAfterSeconds: 90 })).toBe(
      'No account of this pool can take a session now: 2 at the limit of sessions, 1 resting after an error of the vendor. The next one is back in about 2 minutes. Another account is never used on its own; you can choose one here.',
    );
    expect(refused({ revoked: 0, cooling: 0, busy: 1 })).toContain('when one of its sessions has ended');
    expect(refused({ revoked: 2, cooling: 0, busy: 0 })).not.toMatch(/Try again|back in/);
    expect(refused({ revoked: 0, cooling: 0, busy: 0 })).toContain('has no accounts');
    expect(refused({})).toContain('No account of this pool');
  });
});
