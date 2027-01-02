import { describe, expect, it } from 'vitest';
import {
  ControlFrame,
  CreateSession,
  ErrorEnvelope,
  HarnessEvent,
  ModelId,
  CreateProviderProfile,
  PostMessage,
  PROVIDER_NOTE_LIMIT,
  RuntimeFrame,
  SessionEvent,
  sessionState,
  UpdateProviderProfile,
  UpdateSession,
} from './index.ts';

const id = '0193f3a0-0000-7000-8000-000000000001';

describe('contracts', () => {
  it('takes the same names when a provider profile is made and renamed, and nothing else then', () => {
    for (const name of [' team ', 'x'.repeat(120), 'x'.repeat(121), '', '  ']) {
      const made = CreateProviderProfile.safeParse({ kind: 'local', name });
      const renamed = UpdateProviderProfile.safeParse({ name });
      expect(renamed.success, name).toBe(made.success);
      expect(renamed.data?.name).toBe(made.data?.name);
    }
    for (const input of [{}, { name: 'a', kind: 'local' }, { name: 'a', config: {} }]) {
      expect(UpdateProviderProfile.safeParse(input).success).toBe(false);
    }
  });

  it('takes a note on a provider profile as one short line of text', () => {
    const noteOf = (note: unknown) => [
      UpdateProviderProfile.safeParse({ note }),
      CreateProviderProfile.safeParse({ kind: 'local', name: 'a', note }),
    ];
    for (const [note, kept] of [
      [' For heavy\r\n\tbuilds \u0000', 'For heavy builds'],
      ['<b>not markup</b>', '<b>not markup</b>'],
      [`${'x'.repeat(PROVIDER_NOTE_LIMIT)}  `, 'x'.repeat(PROVIDER_NOTE_LIMIT)],
      ['  ', ''],
      [null, null],
    ]) {
      for (const { data } of noteOf(note)) expect(data?.note).toBe(kept);
    }
    for (const note of ['x'.repeat(PROVIDER_NOTE_LIMIT + 1), 1]) {
      for (const { success } of noteOf(note)) expect(success).toBe(false);
    }
  });

  it('accepts every harness event shape and rejects an unknown type', () => {
    const events: unknown[] = [
      { type: 'session.started', harnessSessionId: 'h-1' },
      { type: 'model.reported', model: 'claude-opus-5-6' },
      { type: 'message.delta', text: 'a' },
      { type: 'message.completed', text: 'abc', final: true },
      { type: 'tool.requested', callId: 'c1', server: 'github', tool: 'create_issue', args: { title: 't' } },
      { type: 'tool.completed', callId: 'c1', ok: false, error: 'denied' },
      { type: 'approval.required', approvalId: 'a1', callId: 'c1', server: 'shell', tool: 'run', args: {} },
      { type: 'turn.completed', ok: true, denied: [] },
      { type: 'turn.failed', error: 'boom' },
    ];
    for (const e of events) expect(HarnessEvent.safeParse(e).success).toBe(true);
    expect(HarnessEvent.safeParse({ type: 'nope' }).success).toBe(false);
  });

  it('requires a version on session events', () => {
    expect(SessionEvent.safeParse({ v: 1, type: 'turn.started', turnId: id }).success).toBe(true);
    expect(SessionEvent.safeParse({ type: 'turn.started', turnId: id }).success).toBe(false);
  });

  it('takes the name of a model that can only be a name', () => {
    for (const name of ['opus', 'claude-opus-5-6', 'opus[1m]', 'openai/gpt-6.3-astra', 'my:tag@2']) {
      expect(ModelId.safeParse(name).success).toBe(true);
    }
    // They become arguments of a command line.
    for (const name of ['', '--dangerous', '-m', 'a b', 'a\nb', 'a;b', '$(id)', 'x'.repeat(129)]) {
      expect(ModelId.safeParse(name).success).toBe(false);
    }
  });

  it('tells a choice that goes back to the default from none', () => {
    const body = 'hello';
    expect(PostMessage.parse({ body })).toEqual({ body });
    expect(PostMessage.parse({ body, model: null })).toEqual({ body, model: null });
    expect(UpdateSession.parse({ model: 'opus', reasoningEffort: 'max' })).toEqual({
      ...{ model: 'opus', reasoningEffort: 'max' },
    });
    expect(UpdateSession.safeParse({ reasoningEffort: 'enormous' }).success).toBe(false);
    expect(CreateSession.safeParse({ projectId: id, harness: 'fake', model: '--help' }).success).toBe(false);
  });

  it('accepts what was stored before there were models', () => {
    const started = { v: 1, type: 'turn.started', turnId: id };
    expect(SessionEvent.parse(started)).toEqual(started);
    const now = { ...started, model: 'opus', reasoningEffort: null };
    expect(SessionEvent.parse(now)).toEqual(now);
  });

  it('accepts an interruption with a reason, and one stored before there were any', () => {
    const interrupted = { v: 1, type: 'turn.interrupted', turnId: id };
    for (const event of [
      interrupted,
      { ...interrupted, reason: 'user' },
      { ...interrupted, reason: 'expired' },
    ]) {
      expect(SessionEvent.parse(event)).toEqual(event);
    }
    expect(SessionEvent.safeParse({ ...interrupted, reason: 'weather' }).success).toBe(false);
  });

  it('round-trips runtime frames', () => {
    const start = {
      type: 'turn.start',
      turnId: id,
      harness: 'fake',
      input: 'hello',
      restore: { text: 'User: hi', omittedMessages: 2 },
      harnessSessionId: null,
      toolRules: [{ server: 'github', tool: '*', effect: 'ask' }],
      gatewayUrl: null,
      secretEnv: { TOKEN: 'synthetic' },
    };
    expect(ControlFrame.parse(start)).toEqual(start);
    expect(
      RuntimeFrame.safeParse({
        type: 'turn.event',
        turnId: id,
        seq: 0,
        event: { type: 'message.delta', text: 'x' },
      }).success,
    ).toBe(false);
    expect(
      RuntimeFrame.safeParse({
        type: 'hello',
        protocol: 2,
        token: 'x'.repeat(32),
        runtimeVersion: '1',
        harnesses: [],
      }).success,
    ).toBe(false);
  });

  it('keeps one error envelope', () => {
    expect(ErrorEnvelope.parse({ error: { code: 'not_found', message: 'no such session' } }).error.code).toBe(
      'not_found',
    );
    expect(ErrorEnvelope.safeParse({ error: { code: 'whatever', message: '' } }).success).toBe(false);
  });

  it.each([
    ['idle', 'open', null, false],
    ['queued', 'open', { status: 'queued' }, false],
    ['working', 'open', { status: 'dispatched' }, false],
    ['working', 'open', { status: 'running', waiting: false }, false],
    ['background', 'open', { status: 'running', waiting: true }, false],
    ['awaiting_approval', 'open', { status: 'awaiting_approval' }, false],
    // A subagent asks while the main agent waits for it.
    ['awaiting_approval', 'open', { status: 'running', waiting: true }, true],
    ['failed', 'open', { status: 'failed' }, false],
    ['idle', 'open', { status: 'completed' }, false],
    ['idle', 'open', { status: 'interrupted' }, false],
    ['idle', 'open', { status: 'cancelled' }, false],
    ['archived', 'archived', { status: 'failed' }, false],
  ] as const)('says that a session is %s: %s, %o, asks: %s', (state, status, turn, asks) => {
    expect(sessionState(status, turn, asks)).toBe(state);
  });
});
