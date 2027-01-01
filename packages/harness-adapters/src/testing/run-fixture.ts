import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { HarnessEvent, type ToolRule } from '@yoke/contracts';
import type { HarnessAdapter, TurnInput } from '../adapter.ts';
import type { CliHarnessOptions } from '../cli/options.ts';
import { createTurnControl, type ApprovalDecision, type TurnControl } from '../control.ts';

const FAKE_CLI = join(import.meta.dirname, 'fake-cli.mjs');
const FIXTURES = join(import.meta.dirname, 'fixtures');

/** Like Codex with an API key. The recordings are older than the question. */
const LIMITS_UNKNOWN = {
  'account/rateLimits/read': { error: { code: -32600, message: 'chatgpt authentication required' } },
};

/** What the fake CLI wrote down about how it was run. */
export interface CliRecord {
  pid: number;
  args: string[];
  cwd: string;
  /** What it found in its working directory. */
  repository: string[];
  path: string;
  envNames: string[];
  files: Record<string, { mode: string; content: string }>;
  received: Record<string, unknown>[];
  mismatch: unknown;
}

export interface FixtureRun {
  events: HarnessEvent[];
  cli: CliRecord;
  workdir: string;
}

export type CreateHarness = (options: CliHarnessOptions) => HarnessAdapter;

export interface FixtureOptions extends Partial<TurnInput> {
  /** A recorded transcript by name, or the steps themselves. */
  transcript: string | readonly object[];
  /** What the CLI answers to requests that may come at any time, by method: a `result` or an `error`. */
  asides?: Record<string, object>;
  /** The answer to every approval request. */
  decide?: ApprovalDecision;
  onEvent?: (event: HarnessEvent, control: TurnControl) => void;
  harness?: CliHarnessOptions;
  /** Files that a repository has, by their path in the working directory. */
  repository?: Record<string, string>;
}

export const rule = (server: string, tool: string, effect: ToolRule['effect']): ToolRule => ({
  server,
  tool,
  effect,
});

export class FixtureRunner {
  #dirs: string[] = [];

  async run(create: CreateHarness, options: FixtureOptions): Promise<FixtureRun> {
    const {
      transcript,
      asides = LIMITS_UNKNOWN,
      decide,
      onEvent,
      harness,
      repository = {},
      ...turnOptions
    } = options;
    const dir = await mkdtemp(join(tmpdir(), 'yoke-cli-'));
    this.#dirs.push(dir);
    const recordFile = join(dir, 'record.json');
    const transcriptFile = join(dir, 'transcript.json');
    const { steps } =
      typeof transcript === 'string'
        ? (JSON.parse(await readFile(join(FIXTURES, `${transcript}.json`), 'utf8')) as { steps: object[] })
        : { steps: transcript };
    await writeFile(transcriptFile, JSON.stringify({ steps, asides }));
    const workdir = await mkdtemp(join(dir, 'work-'));
    for (const [path, content] of Object.entries(repository)) {
      await mkdir(dirname(join(workdir, path)), { recursive: true });
      await writeFile(join(workdir, path), content);
    }
    const adapter = create({
      command: [process.execPath, FAKE_CLI, transcriptFile, recordFile],
      baseEnv: { PATH: process.env['PATH'], HOME: '/not-used', YOKE_RUNTIME_TOKEN: 'runtime-token-value' },
      ...harness,
    });
    const turn: TurnInput = {
      turnId: '0193f3a0-0000-7000-8000-000000000001',
      input: 'the message',
      restore: null,
      harnessSessionId: null,
      toolRules: [],
      gatewayUrl: 'http://127.0.0.1:8717/mcp',
      secretEnv: {},
      model: null,
      reasoningEffort: null,
      permissionMode: 'ask',
      workdir,
      ...turnOptions,
    };
    const control = createTurnControl();
    await adapter.prepare(turn);
    const events: HarnessEvent[] = [];
    for await (const event of adapter.run(turn, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type === 'approval.required' && decide) control.resolveApproval(event.approvalId, decide);
      onEvent?.(event, control);
    }
    const cli = JSON.parse(await readFile(recordFile, 'utf8').catch(() => '{}')) as CliRecord;
    return { events, cli, workdir };
  }

  async cleanUp(): Promise<void> {
    await Promise.all(this.#dirs.map((dir) => rm(dir, { recursive: true, force: true })));
    this.#dirs = [];
  }
}
