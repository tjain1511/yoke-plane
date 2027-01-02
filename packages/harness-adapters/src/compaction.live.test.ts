// Compacting with the real CLIs, on request and when the context is full. Only the model is a stand-in, so this
// needs neither an account nor a budget, but an image with the CLIs in it.
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HarnessEvent } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTurnControl } from './index.ts';
import { type Stand, STANDS } from './testing/cli-stands.ts';
import { STUB_SUMMARY } from './testing/model-stub.ts';

/** More than each CLI lets its model have before it compacts, and less than what the model could take. */
const FULL: Record<string, number> = { 'claude-code': 985_000, codex: 250_000, antigravity: 1_000_000 };

describe.each(Object.keys(STANDS))('%s', (kind) => {
  let stand: Stand;
  const workdirs: string[] = [];
  beforeAll(async () => {
    const start = STANDS[kind];
    if (!start) throw new Error(kind);
    stand = await start();
  });
  afterAll(async () => {
    stand.stop();
    await Promise.all(workdirs.map((path) => rm(path, { recursive: true, force: true })));
  });

  async function session() {
    const workdir = await mkdtemp(join(homedir(), 'compaction-'));
    workdirs.push(workdir);
    let harnessSessionId: string | null = null;
    return async (input: string) => {
      stand.sent.length = 0;
      stand.model.compactions.length = 0;
      stand.plan();
      const turn = {
        ...{ turnId: 'turn', input, restore: null, harnessSessionId, model: null, reasoningEffort: null },
        ...{ permissionMode: 'ask' as const, gatewayUrl: null, secretEnv: stand.secretEnv },
        ...{ toolRules: [], workdir, note: 'NOTE ABOUT THE MACHINE' },
      };
      await stand.adapter.prepare(turn);
      const events: HarnessEvent[] = [];
      for await (const event of stand.adapter.run(turn, createTurnControl()))
        events.push(HarnessEvent.parse(event));
      expect(events.at(-1), JSON.stringify(events.at(-1))).toMatchObject({
        type: 'turn.completed',
        ok: true,
      });
      const started = events.flatMap((event) =>
        event.type === 'session.started' ? [event.harnessSessionId] : [],
      );
      // It stays the same conversation, whatever happens to it.
      expect(started).toHaveLength(harnessSessionId === null ? 1 : 0);
      harnessSessionId ??= started[0] ?? null;
      return {
        compacted: events.flatMap((event) => (event.type === 'conversation.compacted' ? [event] : [])),
        answers: events.filter((event) => event.type === 'message.completed' && event.final).length,
      };
    };
  }
  const summary = kind === 'codex' ? null : (expect.stringContaining(STUB_SUMMARY) as string);
  /** What a later turn shows of the older part. Codex gets it back as it came. */
  const KEPT = kind === 'codex' ? 'ENCRYPTED' : STUB_SUMMARY;

  it('compacts when a person asks for it, and goes on', async () => {
    const say = await session();
    expect((await say('The word is ORCHID')).compacted).toEqual([]);
    const { instructions } = stand.adapter.capabilities().compaction;
    const asked = await say(instructions ? '/compact keep the API notes' : '/compact');
    expect(asked.compacted).toEqual([expect.objectContaining({ trigger: 'manual', summary })]);
    expect(stand.model.compactions).toHaveLength(1);
    expect(stand.model.compactions[0]?.includes('keep the API notes')).toBe(instructions);
    expect(stand.model.compactions[0]).toContain('ORCHID');

    const next = await say('Go on');
    expect(next).toEqual({ compacted: [], answers: 1 });
    expect(stand.sent.at(-1)).toContain(KEPT);
  });

  it('compacts by itself when the context is full, and answers then', async () => {
    const say = await session();
    stand.model.tokens = FULL[kind] ?? 0;
    try {
      expect((await say('The word is ORCHID')).compacted).toEqual([]);
      // What it needs to read is less from here on.
      const full = say('Go on');
      const { compacted, answers } = await full;
      expect(compacted[0]).toMatchObject({ trigger: 'auto', summary });
      expect(answers).toBe(1);
    } finally {
      stand.model.tokens = 10;
    }
    expect(await say('And now?')).toMatchObject({ answers: 1 });
    expect(stand.sent.at(-1)).toContain(KEPT);
  });
});
