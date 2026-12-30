// For the live tests: a control-plane stub inside a machine, next to the runtime, so that nothing
// outside has to reach this computer.
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_HARNESS_VERSIONS } from '@yoke/contracts';
import { build } from 'esbuild';
import { execute, type MachineShell } from '../bootstrap.ts';
import type { StubCommand } from './control-plane-stub.ts';

const DIR = '/tmp/yoke-stub';
const PORT = 8099;

interface Recorded {
  at: number;
  connection: number;
  frame: {
    type: string;
    token?: string;
    turnId?: string;
    seq?: number;
    event?: { type: string; text?: string };
  };
}

export const log = (step: string, data: Record<string, unknown>): void => {
  console.log(JSON.stringify({ step, ...data }));
};
export async function timed<T>(step: string, action: () => Promise<T>): Promise<T> {
  const since = performance.now();
  const result = await action();
  log(step, { ms: Math.round(performance.now() - since) });
  return result;
}

export async function until<T>(
  what: string,
  limitMs: number,
  look: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const found = await look();
    if (found !== undefined) return found;
    if (performance.now() > deadline) throw new Error(`${what} did not happen in ${String(limitMs)} ms`);
    await sleep(500);
  }
}

export interface Turn {
  seqs: (number | undefined)[];
  events: (string | undefined)[];
  answer: string;
}

/** `shell` is asked for every command, because a connection may not outlive a pause. */
export function insideMachine(shell: () => Promise<MachineShell>) {
  const run = async (command: string, env: Record<string, string> = {}): Promise<string> =>
    (await execute(await shell(), { command, env }, 60_000)).trim();

  const frames = async (): Promise<Recorded[]> =>
    (await run(`cat ${DIR}/frames.jsonl`))
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Recorded);
  const hellos = async () => (await frames()).filter(({ frame }) => frame.type === 'hello');
  const command = (value: StubCommand) =>
    run(`printf '%s\\n' "$VALUE" >> ${DIR}/commands.jsonl`, { VALUE: JSON.stringify(value) });

  return {
    controlPlaneUrl: `http://127.0.0.1:${String(PORT)}`,
    run,
    frames,
    hellos,
    command,
    runtimePid: () => run('cut -d" " -f2 /var/lib/yoke/runtime'),

    async uploadStub(): Promise<void> {
      const stub = await build({
        entryPoints: [fileURLToPath(new URL('control-plane-stub.ts', import.meta.url))],
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        write: false,
        minify: true,
        banner: {
          js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
        },
      });
      // Outside /tmp, which a restart may empty.
      await run('mkdir -p /opt/yoke-stub');
      const content = new Uint8Array(stub.outputFiles[0]?.contents ?? []);
      await (await shell()).upload('/opt/yoke-stub/stub.mjs', content);
    },
    /** Starts it with empty records, once the bootstrap has installed Node.js. */
    startStub: () =>
      run(
        `mkdir -p ${DIR} && cd ${DIR} && rm -f ./*.jsonl && touch frames.jsonl commands.jsonl && ` +
          `(setsid sh -c 'until [ -x "$(ls -d /opt/yoke/node-*/bin/node 2>/dev/null)" ]; do sleep 0.1; done; ` +
          `exec /opt/yoke/node-*/bin/node /opt/yoke-stub/stub.mjs ${DIR} ${String(PORT)}' ` +
          `>stub.log 2>&1 </dev/null &)`,
      ),
    async firstHello(): Promise<Recorded> {
      try {
        return await until('hello', 30_000, async () => (await hellos())[0]);
      } catch (error) {
        log('no-hello', {
          stub: await run(`tail -c 600 ${DIR}/stub.log`),
          runtime: await run('tail -c 600 /var/log/yoke-runtime.log'),
          processes: await run('ps -eo pid,etimes,user,args | grep -E "yoke|node" | cut -c1-160'),
          frames: (await frames()).length,
        });
        throw error;
      }
    },

    /** Runs a turn to its end. */
    async turn(turnId: string, input: string): Promise<Turn> {
      await command({ do: 'turn', turnId, input });
      const seen = await until('the end of the turn', 30_000, async () => {
        const events = (await frames()).filter(({ frame }) => frame.turnId === turnId);
        return events.at(-1)?.frame.event?.type === 'turn.completed' ? events : undefined;
      });
      const events = seen.map(({ frame }) => frame.event?.type);
      log('turn', { events: events.join(' ') });
      const answer = seen.find(({ frame }) => frame.event?.type === 'message.completed');
      return { seqs: seen.map(({ frame }) => frame.seq), events, answer: answer?.frame.event?.text ?? '' };
    },

    /** The user of the runtime, its variables, and where its token can be seen. */
    async exposure(token: string) {
      const pid = await run('cut -d" " -f2 /var/lib/yoke/runtime');
      // The bracket keeps this command from finding itself.
      const pattern = `[${token.slice(0, 1)}]${token.slice(1)}`;
      const places = '/opt/yoke /var/lib/yoke /var/lib/cloud /var/log /home /run/yoke';
      return {
        user: await run(`stat -c %U /proc/${pid}`),
        variables: await run(
          `tr '\\0' '\\n' < /proc/${pid}/environ | cut -d= -f1 | LC_ALL=C sort | tr '\\n' ' '`,
        ),
        commandLines: await run(
          `cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' | grep -c "$P" || true`,
          {
            P: pattern,
          },
        ),
        files: await run(`grep -rl "$P" ${places} 2>/dev/null || true`, { P: pattern }),
      };
    },
    harnessVersions: () =>
      run(
        `setpriv --reuid=yoke --regid=yoke --init-groups env HOME=/home/yoke ` +
          `PATH="$(tr '\\0' '\\n' < /proc/$(cut -d' ' -f2 /var/lib/yoke/runtime)/environ | sed -n 's/^PATH=//p')" ` +
          `sh -c 'claude --version; codex --version'`,
      ),
  };
}
/** What the runtime of `exposure` should look like. */
export const HIDDEN = {
  user: 'yoke',
  variables:
    'HOME LANG LOGNAME NODE_ENV PATH USER YOKE_CONTROL_PLANE_URL YOKE_RUNTIME_TOKEN YOKE_RUNTIME_VERSION YOKE_WORKDIR',
  commandLines: '0',
  files: '',
};
export const HARNESSES = [
  { kind: 'claude-code', version: SUPPORTED_HARNESS_VERSIONS['claude-code'] },
  { kind: 'codex', version: SUPPORTED_HARNESS_VERSIONS.codex },
];
export const TURNS = [1, 2, 3].map((n) => `0193f3a0-0000-7000-8000-00000000000${String(n)}`) as [
  string,
  string,
  string,
];
