// Skills and connectors with the real CLIs, for every harness alike. Only the model is a stand-in, so
// this needs neither an account nor a budget, but an image with the CLIs in it.
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HarnessEvent, type SkillPackage } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApprovalDecision, createTurnControl } from './index.ts';
import { type Call, type Stand, STANDS } from './testing/cli-stands.ts';
import { MarkerServer } from './testing/marker-server.ts';
import { rule } from './testing/run-fixture.ts';

const skill = (name: string): SkillPackage => ({
  name,
  description: `Synthetic description of ${name}.`,
  whenToUse: `Use when asked for "${name}": now.`,
  // What one of the CLIs would replace by something else, or run.
  instructions: `Body of ${name}: $ARGUMENTS costs $1, !\`touch ran\`.`,
  files: [
    {
      path: 'scripts/run.sh',
      executable: true,
      content: Buffer.from('#!/bin/sh\necho RAN\n').toString('base64'),
    },
  ],
});

const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);

describe.each(Object.keys(STANDS))('%s', (kind) => {
  let stand: Stand;
  let gateway: MarkerServer;
  const workdirs: string[] = [];
  beforeAll(async () => {
    const start = STANDS[kind];
    if (!start) throw new Error(kind);
    [stand, gateway] = await Promise.all([start(), MarkerServer.start(8719)]);
  });
  afterAll(async () => {
    stand.stop();
    gateway.stop();
    await Promise.all(workdirs.map((path) => rm(path, { recursive: true, force: true })));
  });

  async function session() {
    const workdir = await mkdtemp(join(homedir(), 'skills-'));
    workdirs.push(workdir);
    let harnessSessionId: string | null = null;
    const pathOf = (name: string, file = 'SKILL.md') =>
      join(workdir, '.yoke/harness', kind, stand.directory, name, file);
    const turn = async (
      skills: SkillPackage[],
      calls: Call[],
      { decide = 'deny', connector = 'ask' }: { decide?: ApprovalDecision; connector?: 'ask' | 'deny' } = {},
    ) => {
      stand.sent.length = 0;
      stand.plan(...calls);
      const input = {
        ...{
          turnId: 'turn',
          input: 'go',
          restore: null,
          harnessSessionId,
          model: null,
          reasoningEffort: null,
        },
        ...{ permissionMode: 'ask' as const, gatewayUrl: gateway.url, secretEnv: stand.secretEnv },
        ...{ toolRules: [rule('yoke', '*', connector), rule('*', '*', 'ask')], workdir, skills },
      };
      await stand.adapter.prepare(input);
      const control = createTurnControl();
      const events: HarnessEvent[] = [];
      for await (const event of stand.adapter.run(input, control)) {
        events.push(HarnessEvent.parse(event));
        if (event.type === 'approval.required') control.resolveApproval(event.approvalId, decide);
        if (event.type === 'session.started') ({ harnessSessionId } = event);
      }
      expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'turn.completed', ok: true });
      return events;
    };
    return { workdir, pathOf, turn };
  }

  it('is told what a skill is for, and opens it without a question', async () => {
    const { workdir, pathOf, turn } = await session();
    const events = await turn([skill('one')], [{ open: 'one', path: pathOf('one') }]);
    expect(stand.sent[0]).toContain('Synthetic description of one.');
    expect(stand.sent[0]).toContain('now.');
    expect(stand.sent[0]).not.toContain('Body of one');
    expect(ofType(events, 'approval.required')).toEqual([]);
    expect(ofType(events, 'tool.completed')).toMatchObject([{ ok: true }]);
    expect(ofType(events, 'skill.used')).toMatchObject([{ skill: 'one' }]);
    // As it was written, whatever the CLI does with such texts.
    expect(stand.sent.at(-1)).toMatch(/Body of one: \$ARGUMENTS costs \$1, ! ?`touch ran`\./);
    expect(await readdir(workdir)).not.toContain('ran');
  });

  it('has the skills of its turn and no others, in one conversation', async () => {
    const { pathOf, turn } = await session();
    await turn([skill('one')], [{ open: 'one', path: pathOf('one') }]);
    const both = await turn([skill('one'), skill('two')], [{ open: 'two', path: pathOf('two') }]);
    expect(ofType(both, 'skill.used')).toMatchObject([{ skill: 'two' }]);
    const gone = await turn([skill('two')], [{ open: 'one', path: pathOf('one') }]);
    expect(ofType(gone, 'skill.used')).toEqual([]);
    expect(ofType(gone, 'tool.completed')).toMatchObject([{ ok: false }]);
    expect(await readdir(join(pathOf('two'), '../..'))).not.toContain('one');
  });

  it('asks before it runs a script of a skill', async () => {
    const { pathOf, turn } = await session();
    const run = [{ run: pathOf('one', 'scripts/run.sh') }];
    const denied = await turn([skill('one')], run);
    expect(ofType(denied, 'approval.required')).toHaveLength(1);
    expect(ofType(denied, 'tool.completed')).toMatchObject([{ ok: false }]);
    const allowed = await turn([skill('one')], run, { decide: 'allow' });
    expect(ofType(allowed, 'approval.required')).toHaveLength(1);
    expect(stand.sent.at(-1)).toContain('RAN');
  });

  it('calls a tool of the gateway once it may, and not when a rule forbids it', async () => {
    const { turn } = await session();
    const marker = `m-${randomBytes(6).toString('hex')}`;
    const before = await gateway.calls();
    const allowed = await turn([], [{ marker }], { decide: 'allow' });
    expect(ofType(allowed, 'approval.required')).toMatchObject([{ server: 'yoke', tool: 'echo_marker' }]);
    expect(ofType(allowed, 'tool.completed')).toMatchObject([{ ok: true, text: `http-a:${marker}` }]);
    expect(stand.sent.at(-1)).toContain(`http-a:${marker}`);
    const refused = await turn([], [{ marker }], { connector: 'deny' });
    expect(ofType(refused, 'approval.required')).toEqual([]);
    expect(ofType(refused, 'tool.completed')).toMatchObject([{ ok: false }]);
    expect(await gateway.calls()).toBe(before + 1);
  });
});
