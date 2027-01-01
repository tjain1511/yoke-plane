import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessEvent } from '@yoke/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { TurnControl } from './control.ts';
import { endedTask } from './antigravity/conversations.ts';
import { commandResult } from './antigravity/results.ts';
import { createAntigravityHarness, createClaudeCodeHarness, createCodexHarness } from './index.ts';
import { FixtureRunner, rule, type CreateHarness, type FixtureOptions } from './testing/run-fixture.ts';

// What the real CLIs report about subagents and background commands, recorded with a stand-in model.

const runner = new FixtureRunner();
afterEach(() => runner.cleanUp());

interface Harness {
  create: CreateHarness;
  secretEnv: Record<string, string>;
}
const claude: Harness = {
  create: createClaudeCodeHarness,
  secretEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-claude-token-value' },
};
const codex: Harness = { create: createCodexHarness, secretEnv: { OPENAI_API_KEY: 'synthetic-openai-key' } };
const agy: Harness = {
  create: createAntigravityHarness,
  secretEnv: { YOKE_AGY_TOKEN: JSON.stringify({ token: { access_token: 'synthetic-google-token-value' } }) },
};

async function run({ create, secretEnv }: Harness, options: FixtureOptions) {
  const { harness, ...rest } = options;
  const result = await runner.run(create, {
    ...{ secretEnv, toolRules: [rule('*', '*', 'allow')], ...rest },
    harness: { followUpMs: 200, exitGraceMs: 200, ...harness },
  });
  expect(result.cli.mismatch ?? null).toBeNull();
  return result;
}

/** One line for each event that is about activities or answers. */
const story = (events: HarnessEvent[]): string[] =>
  events.flatMap((event) => {
    switch (event.type) {
      case 'activity.started': {
        const { kind, title, parentId, reports } = event.activity;
        return [
          `+ ${kind} "${title}"${parentId ? ' nested' : ''}${reports === 'progress' ? '' : ' (start only)'}`,
        ];
      }
      case 'activity.ended':
        return [`- ${event.status}/${event.ending} ${String(event.exitCode)} ${String(event.result)}`];
      case 'activity.message':
        return [`  said ${event.text}`];
      case 'activity.output':
        return [`  printed ${event.tail.trim().split('\n').at(-1) ?? ''}`];
      case 'tool.requested':
      case 'approval.required':
        return event.activityId === undefined ? [] : [`  ${event.type} ${event.server}/${event.tool}`];
      case 'agent.state':
        return [event.state];
      case 'message.completed':
        return [`${event.final ? 'answer' : 'text'} ${event.text}`];
      case 'turn.completed':
      case 'turn.failed':
        return [event.type];
      default:
        return [];
    }
  });
/** Does something once the main agent has answered and waits, with the ID of what runs. */
const whenWaiting = (act: (control: TurnControl, id: string) => void) => {
  let running = '';
  return (event: HarnessEvent, control: TurnControl) => {
    if (event.type === 'activity.started') running = event.activity.id;
    if (event.type === 'agent.state' && event.state === 'waiting') act(control, running);
  };
};
const started = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === 'activity.started' ? [event.activity] : []));

describe('claude-code', () => {
  it('goes on until its subagents are done, and answers again after each', async () => {
    const { events } = await run(claude, { transcript: 'claude-code-agents' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "text Starting two.",
        "+ subagent "Find callers"",
        "+ subagent "Read docs"",
        "  said Looking.",
        "  tool.requested claude-code/Bash",
        "  tool.requested claude-code/Bash",
        "answer All done.",
        "waiting",
        "  said Found 3 callers",
        "- completed/finished null Found 3 callers",
        "working",
        "answer After one",
        "waiting",
        "  said Docs read",
        "- completed/finished null Docs read",
        "working",
        "answer After two",
        "turn.completed",
      ]
    `);
    const calls = events.flatMap((event) => (event.type === 'tool.requested' ? [event] : []));
    const [first] = started(events);
    expect(first).toMatchObject({
      callId: calls.find(({ tool }) => tool === 'Task')?.callId,
      stoppable: true,
    });
    // The tokens of all three answers, not only of the last.
    const end = events.at(-1);
    expect(end?.type === 'turn.completed' && end.modelUsage?.[0]?.outputTokens).toBeGreaterThan(10);
  });

  it('waits for a subagent like for a tool when it is told to', async () => {
    const { events } = await run(claude, { transcript: 'claude-code-agent-foreground' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ subagent "Fg agent"",
        "  tool.requested claude-code/Bash",
        "- completed/finished null fg result",
        "answer All done.",
        "turn.completed",
      ]
    `);
  });

  it('shows a command that goes on after the answer, with its command and exit code', async () => {
    const { events } = await run(claude, { transcript: 'claude-code-background' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "Count slowly"",
        "answer It runs in the background.",
        "waiting",
        "- completed/finished 0 null",
        "working",
        "answer Heard.",
        "turn.completed",
      ]
    `);
    expect(started(events)[0]).toMatchObject({ detail: expect.stringContaining('echo line $i') as string });
  });

  it('answers the message that ended a command, not what the CLI heard about that command', async () => {
    const { events } = await run(claude, {
      transcript: 'claude-code-after-stopped',
      harnessSessionId: '00000000-0000-4000-8000-000000000001',
    });
    expect(story(events)).toEqual(['answer ok', 'turn.completed']);
  });

  it('takes a command that a subagent waits for as a call, not as something in the background', async () => {
    const { events } = await run(claude, {
      transcript: 'claude-code-agent-command',
      onEvent: whenWaiting((control) => {
        control.finishSoon();
      }),
    });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ subagent "Run sleep 8 then echo alpha"",
        "+ background_command "Sleep 600 seconds in background"",
        "answer started",
        "waiting",
        "  tool.requested claude-code/Bash",
        "  said alpha",
        "- completed/finished null alpha",
        "working",
        "answer The subagent finished and reported **alpha**. The \`sleep 600\` background command is still running; I'll report when it completes.",
        "- cancelled/next_message null null",
        "turn.completed",
      ]
    `);
  });

  it('shows a command that its agent stops waiting for', async () => {
    const input = { command: 'make', description: 'Build' };
    const task = { task_id: 'b1', run_id: 'r1', tool_use_id: 'toolu_1' };
    const result = { type: 'tool_result', tool_use_id: 'toolu_1', content: 'moved to the background' };
    const { events } = await run(claude, {
      transcript: [
        { in: { type: 'user' } },
        {
          out: {
            type: 'assistant',
            message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input }] },
          },
        },
        {
          out: {
            ...{ type: 'system', subtype: 'task_started', ...task, description: 'Build' },
            ...{ is_backgrounded: false, task_type: 'local_bash' },
          },
        },
        {
          out: {
            ...{ type: 'user', message: { content: [result] } },
            tool_use_result: { backgroundTaskId: 'b1', backgroundOutputPath: '/no/such/file' },
          },
        },
        { out: { type: 'result', subtype: 'success', result: 'It builds.' } },
        { in: { type: 'control_request', request: { subtype: 'stop_task', task_id: 'b1' } } },
      ],
      onEvent: whenWaiting((control) => {
        control.finishSoon();
      }),
    });
    expect(story(events)).toEqual([
      '+ background_command "Build"',
      'answer It builds.',
      'waiting',
      '- cancelled/next_message null null',
      'turn.completed',
    ]);
  });

  it('says how a command failed', async () => {
    const { events } = await run(claude, { transcript: 'claude-code-background-fail' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "Fails"",
        "- failed/finished 3 null",
        "answer ok",
        "waiting",
        "working",
        "answer n1",
        "turn.completed",
      ]
    `);
  });

  it('says which subagent asks', async () => {
    const { events } = await run(claude, {
      transcript: 'claude-code-agent-approval',
      ...{ toolRules: [rule('*', '*', 'ask'), rule('claude-code', 'Task', 'allow')], decide: 'allow' },
    });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ subagent "Asks"",
        "  tool.requested claude-code/Bash",
        "  approval.required claude-code/Bash",
        "answer waiting",
        "waiting",
        "  said made",
        "- completed/finished null made",
        "working",
        "answer end",
        "turn.completed",
      ]
    `);
  });

  it('stops one command when somebody asks for it', async () => {
    const { events } = await run(claude, {
      transcript: 'claude-code-background-stop',
      onEvent: whenWaiting((control, id) => {
        control.stopActivity(id);
      }),
    });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "Long"",
        "answer ok",
        "waiting",
        "- cancelled/stopped null null",
        "turn.completed",
      ]
    `);
  });

  it('knows when the agent stopped a command itself, and does not wait for a word about it', async () => {
    const { events } = await run(claude, { transcript: 'claude-code-background-stopped' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "Long"",
        "answer ok",
        "waiting",
        "- cancelled/stopped null null",
        "turn.completed",
      ]
    `);
  });

  it('shows a subagent that starts something itself, and is started again', async () => {
    const { events } = await run(claude, { transcript: 'claude-code-agent-again' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ subagent "Outer"",
        "  tool.requested claude-code/Bash",
        "  tool.requested claude-code/Task",
        "+ subagent "Inner" nested",
        "+ background_command "Inner bg" nested",
        "answer ok",
        "waiting",
        "- completed/finished null inner done",
        "  said outer waiting",
        "- completed/finished null outer waiting",
        "working",
        "answer n1",
        "waiting",
        "- completed/finished 0 null",
        "+ subagent "Outer"",
        "  said o2",
        "- completed/finished null o2",
        "working",
        "answer n2",
        "turn.completed",
      ]
    `);
  });
});

/** A command that runs for ever, whose output is in a file. */
const endless = (outputPath: string) => {
  const task = { task_id: 'b1', run_id: 'r1', tool_use_id: 'toolu_1' };
  const input = { command: 'npm run dev', description: 'Dev server' };
  const use = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input };
  const says = (...content: object[]) => ({ out: { type: 'assistant', message: { content } } });
  const answers = { type: 'tool_result', tool_use_id: 'toolu_1', content: 'running' };
  return [
    { in: { type: 'user' } },
    { out: { type: 'system', subtype: 'init', session_id: 's' } },
    says(use),
    {
      out: {
        ...{ type: 'system', subtype: 'task_started', ...task, description: 'Dev server' },
        ...{ is_backgrounded: true, task_type: 'local_bash' },
      },
    },
    {
      out: {
        ...{ type: 'user', message: { content: [answers] } },
        tool_use_result: { backgroundTaskId: 'b1', backgroundOutputPath: outputPath },
      },
    },
    says({ type: 'text', text: 'It runs.' }),
    { out: { type: 'result', subtype: 'success', result: 'It runs.' } },
    { in: { type: 'control_request', request: { subtype: 'stop_task', task_id: 'b1' } } },
  ];
};

describe('a command that does not end by itself', () => {
  it('is ended by the next message', async () => {
    const { events } = await run(claude, {
      transcript: endless('/no/such/file'),
      onEvent: whenWaiting((control) => {
        control.finishSoon();
      }),
    });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "Dev server"",
        "answer It runs.",
        "waiting",
        "- cancelled/next_message null null",
        "turn.completed",
      ]
    `);
  });

  it('is ended with the answer when a message waits already', async () => {
    const { events } = await run(claude, {
      transcript: endless('/no/such/file'),
      onEvent: (event, control) => {
        if (event.type === 'session.started') control.finishSoon();
      },
    });
    expect(story(events).slice(-2)).toEqual(['- cancelled/next_message null null', 'turn.completed']);
  });

  it('is ended after the time that the turn allows', async () => {
    const { events } = await run(claude, { transcript: endless('/no/such/file'), backgroundMs: 50 });
    expect(story(events).slice(-2)).toEqual(['- cancelled/time_limit null null', 'turn.completed']);
  });

  it('shows the end of what it prints, without a secret', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'yoke-output-'));
    const path = join(directory, 'output');
    await writeFile(path, `${'x'.repeat(50_000)}\ntoken synthetic-claude-token-value\nready\n`);
    try {
      const { events } = await run(claude, {
        ...{ transcript: endless(path), backgroundMs: 200, harness: { outputMs: 20 } },
      });
      const printed = events.flatMap((event) => (event.type === 'activity.output' ? [event.tail] : []));
      // Once: nothing new came after it.
      expect(printed).toEqual([expect.stringMatching(/^x+\ntoken \[redacted\]\nready\n$/)]);
      expect(printed[0]).toHaveLength(4_000);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('codex', () => {
  it('tells what each subagent does, and how it ended', async () => {
    const { events } = await run(codex, { transcript: 'codex-agents' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ subagent "find callers"",
        "+ subagent "read docs"",
        "  tool.requested codex/shell",
        "  said Docs read",
        "- completed/finished null Docs read",
        "  tool.requested codex/shell",
        "  said Found 3",
        "- completed/finished null Found 3",
        "answer all done",
        "turn.completed",
      ]
    `);
  });

  it('goes on until a subagent is done that the main agent did not wait for', async () => {
    const { events } = await run(codex, { transcript: 'codex-agent-outlives' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ subagent "slow one"",
        "answer not waiting",
        "waiting",
        "  tool.requested codex/shell",
        "  said slow done",
        "- completed/finished null slow done",
        "turn.completed",
      ]
    `);
  });

  it('takes a command for one in the background once the agent goes on', async () => {
    const { events } = await run(codex, { transcript: 'codex-background' });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "for i in 1 2 3 4 5 6; do echo line $i; sleep 1; done"",
        "answer running in background",
        "waiting",
        "  printed line 6",
        "- completed/finished 0 null",
        "turn.completed",
      ]
    `);
    const [command] = started(events);
    expect(command).toMatchObject({ callId: command?.id, detail: command?.title });
  });

  it('stops one command, or one subagent', async () => {
    const stop = whenWaiting((control, id) => {
      control.stopActivity(id);
    });
    const command = await run(codex, { transcript: 'codex-background-stop', onEvent: stop });
    expect(story(command.events)).toMatchInlineSnapshot(`
      [
        "+ background_command "sleep 60"",
        "answer bg",
        "waiting",
        "- cancelled/stopped null null",
        "turn.completed",
      ]
    `);
    const agent = await run(codex, {
      transcript: 'codex-agent-stop',
      onEvent: (event, control) => {
        // It has a turn to stop from then on.
        if (event.type === 'tool.requested' && event.activityId) control.stopActivity(event.activityId);
      },
    });
    expect(story(agent.events)).toMatchInlineSnapshot(`
      [
        "+ subagent "slow one"",
        "answer not waiting",
        "waiting",
        "  tool.requested codex/shell",
        "- cancelled/stopped null null",
        "turn.completed",
      ]
    `);
  });

  it('says which subagent asks', async () => {
    const { events } = await run(codex, {
      ...{ transcript: 'codex-agent-approval', toolRules: [rule('*', '*', 'ask')], decide: 'allow' },
    });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ subagent "asker"",
        "  tool.requested codex/shell",
        "  approval.required codex/shell",
        "  said made",
        "- completed/finished null made",
        "answer end",
        "turn.completed",
      ]
    `);
  });
});

describe('antigravity', () => {
  it('has the output of a command that ended later without the words of the CLI', () => {
    const agent = '00000000-0000-4000-8000-000000000001';
    const news = (output: string) =>
      `The following is a <SYSTEM_MESSAGE>\nTask id "${agent}/task-2" finished with result:\n` +
      `Duration: 4s\nCommand exited with code 0.\n\n${output}\nLog: file:///home/a b/task-2.log\n</SYSTEM_MESSAGE>`;
    const text = (output: string) => commandResult(endedTask(news(output))?.result ?? '').result;
    expect(endedTask(news(''))).toMatchObject({ agent, step: 2 });
    expect(text('Command output:\nLog: mine\r\nalpha\r\n')).toEqual({ ok: true, text: 'Log: mine\nalpha\n' });
    expect(text('No output from the command.')).toEqual({ ok: true, text: '' });
    expect(endedTask('Something else.')).toBeUndefined();
  });

  it('shows what a subagent says, calls and is asked about', async () => {
    const { events } = await run(agy, {
      ...{ transcript: 'antigravity-agents', toolRules: [rule('*', '*', 'ask')], decide: 'allow' },
    });
    // The subagent works while the main agent waits, so neither has a place in the order of the other.
    const ofAgent = /^(?: {2}|[+-] )/;
    const all = story(events);
    expect(all.filter((line) => ofAgent.test(line))).toMatchInlineSnapshot(`
      [
        "+ subagent "Reader"",
        "  said Looking.",
        "  tool.requested antigravity/run_command",
        "  approval.required antigravity/run_command",
        "  tool.requested antigravity/list_dir",
        "  said Child report.",
        "- completed/finished null Child report.",
      ]
    `);
    expect(all.filter((line) => !ofAgent.test(line))).toMatchInlineSnapshot(`
      [
        "answer Waiting for it.",
        "waiting",
        "working",
        "answer All done.",
        "turn.completed",
      ]
    `);
    const agent = started(events)[0];
    expect(agent).toMatchObject({ reports: 'progress', stoppable: true, takesMessages: true });
    const asked = events.find((event) => event.type === 'approval.required');
    expect(asked).toMatchObject({ tool: 'run_command', activityId: agent?.id });
    // One card for the call, although the CLI has two names for it.
    const calls = events.filter((event) => event.type === 'tool.requested' && event.tool === 'run_command');
    expect(calls).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ modelUsage: [{ inputTokens: 36, outputTokens: 30 }] });
  });

  it('keeps a turn open for a command in the background', async () => {
    const { events } = await run(agy, {
      ...{ transcript: 'antigravity-background', toolRules: [rule('*', '*', 'allow')] },
    });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "echo first; sleep 4; echo last; exit 2"",
        "answer It runs.",
        "waiting",
        "working",
        "  printed last",
        "- failed/finished 2 null",
        "answer It ended.",
        "turn.completed",
      ]
    `);
  });

  it('lets the agent answer again when a server that it left ends', async () => {
    const { events } = await run(agy, {
      ...{ transcript: 'antigravity-daemon', toolRules: [rule('*', '*', 'allow')] },
    });
    expect(story(events)).toMatchInlineSnapshot(`
      [
        "+ background_command "echo up; sleep 4; echo down"",
        "answer It is up.",
        "waiting",
        "  printed down",
        "- completed/finished 0 null",
        "working",
        "answer It went down.",
        "turn.completed",
      ]
    `);
  });
});
