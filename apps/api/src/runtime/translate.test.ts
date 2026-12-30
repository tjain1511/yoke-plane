import type { HarnessEvent } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { translate, type Translation } from './translate.ts';

const turnId = '0193f3a0-0000-7000-8000-000000000001';
const base = { v: 1, turnId };
const call = { callId: 'c1', server: 'github', tool: 'write', args: { a: 1 } };

describe('translate', () => {
  it.each<[string, HarnessEvent, object]>([
    [
      'a new harness session',
      { type: 'session.started', harnessSessionId: 'h1' },
      { kind: 'harness_session', harnessSessionId: 'h1' },
    ],
    ['the model that answers', { type: 'model.reported', model: 'big' }, { kind: 'model', model: 'big' }],
    [
      'streamed text',
      { type: 'message.delta', text: 'hi' },
      { kind: 'relay', event: { ...base, type: 'message.delta', text: 'hi' } },
    ],
    [
      'an interim message, as a break between streamed texts',
      { type: 'message.completed', text: 'hi', final: false },
      { kind: 'relay', event: { ...base, type: 'message.delta', text: '\n\n' } },
    ],
    ['the answer', { type: 'message.completed', text: 'hi', final: true }, { kind: 'answer', body: 'hi' }],
    [
      'a tool call, naming its server a connector',
      { type: 'tool.requested', ...call },
      {
        kind: 'relay',
        event: {
          ...base,
          type: 'tool.requested',
          callId: 'c1',
          connector: 'github',
          tool: 'write',
          arguments: { a: 1 },
        },
      },
    ],
    [
      'a tool result',
      { type: 'tool.completed', callId: 'c1', ok: false, error: 'no' },
      { kind: 'relay', event: { ...base, type: 'tool.completed', callId: 'c1', ok: false, error: 'no' } },
    ],
    [
      'a question',
      { type: 'approval.required', approvalId: 'h-a', ...call },
      {
        kind: 'approval',
        harnessApprovalId: 'h-a',
        callId: 'c1',
        connector: 'github',
        tool: 'write',
        arguments: { a: 1 },
      },
    ],
    [
      'success',
      { type: 'turn.completed', ok: true, denied: ['x/y'], usage: { tokens: 3 } },
      {
        kind: 'end',
        outcome: 'completed',
        event: { ...base, type: 'turn.completed', denied: ['x/y'] },
        usage: { tokens: 3 },
      },
    ],
    [
      'a failure',
      { type: 'turn.failed', error: 'boom' },
      {
        kind: 'end',
        outcome: 'failed',
        event: { ...base, type: 'turn.failed', error: 'boom' },
        error: 'boom',
      },
    ],
    [
      'an interruption',
      { type: 'turn.failed', error: 'interrupted' },
      { kind: 'end', outcome: 'interrupted', event: { ...base, type: 'turn.interrupted' } },
    ],
    [
      'the limits of the plan',
      { type: 'limits.reported', limits: { plan: null, windows: [] } },
      { kind: 'limits', limits: { plan: null, windows: [] } },
    ],
    [
      'what a turn used until now',
      { type: 'usage.reported', modelUsage: [] },
      { kind: 'relay', event: { ...base, type: 'turn.usage', modelUsage: [] } },
    ],
  ])('maps %s', (_name, event, expected) => {
    expect(translate(turnId, event)).toEqual(expected);
  });

  it('names the user as the reason only when one asked for the interruption', () => {
    const interrupted = { type: 'turn.failed', error: 'interrupted' } as const;
    expect(translate(turnId, interrupted, true)).toMatchObject({ event: { reason: 'user' } });
    expect(translate(turnId, { type: 'turn.failed', error: 'boom' }, true)).toEqual(
      translate(turnId, { type: 'turn.failed', error: 'boom' }),
    );
  });

  it('passes on what a turn used, however it ended', () => {
    const modelUsage = [
      {
        ...{ model: 'm', inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 },
        ...{ reasoningTokens: 0, reportedCostMicros: null },
      },
    ];
    for (const end of [
      { type: 'turn.completed', ok: true, denied: [] },
      { type: 'turn.completed', ok: false, denied: [] },
      { type: 'turn.failed', error: 'boom' },
      { type: 'turn.failed', error: 'interrupted' },
    ] as const) {
      expect(translate(turnId, { ...end, denied: [], modelUsage } as HarnessEvent)).toMatchObject({
        modelUsage,
      });
    }
  });

  it('says that a limit ended a turn, also when only the words of the error do', () => {
    const limit = { window: 'five_hour', minutes: 300, resetsAt: '2026-12-29T13:34:00.000Z' };
    const reported = translate(turnId, { type: 'turn.failed', error: 'You are out.', limit });
    const error =
      'The 5-hour usage limit of this account is reached. It resets on 29 December 2026 at 13:34 UTC.\n\nYou are out.';
    expect(reported).toMatchObject({ outcome: 'failed', error, limit, event: { error, limit } });
    const words = translate(turnId, { type: 'turn.failed', error: '429 RESOURCE_EXHAUSTED' });
    expect(words).toMatchObject({ limit: { window: null, resetsAt: null } });
    expect(translate(turnId, { type: 'turn.failed', error: 'boom' })).not.toHaveProperty('limit');
  });

  it('counts a completed turn that was not ok as failed', () => {
    const result: Translation = translate(turnId, { type: 'turn.completed', ok: false, denied: [] });
    expect(result).toMatchObject({ kind: 'end', outcome: 'failed', event: { type: 'turn.failed' } });
  });
});
