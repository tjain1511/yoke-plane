import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HookRelay, relayCommand, writeRelay } from './hook-relay.ts';
import type { JsonObject } from './json-lines.ts';

/** Runs the command as a harness does. */
const ask = (command: string, input: string) =>
  new Promise<{ code: number; stdout: string }>((resolve) => {
    const child = execFile('/bin/sh', ['-c', command], (error, stdout) => {
      resolve({ code: Number(error?.code ?? 0), stdout });
    });
    child.stdin?.end(input);
  });

it('passes on what a harness says to a hook, and gives back the answer, for one turn', async () => {
  const home = await mkdtemp(join(tmpdir(), "yoke relay's-"));
  try {
    await writeRelay(home);
    const asked: [string, JsonObject][] = [];
    const relay = await HookRelay.start(home, async (event, input) => {
      asked.push([event, input]);
      return Promise.resolve({ long: 'x'.repeat(200_000) });
    });
    const command = relayCommand(home, 'PreToolUse');
    const input = { tool_name: 'Bash', text: 'ü'.repeat(100_000) };
    const answers = await Promise.all([1, 2].map(() => ask(command, JSON.stringify(input))));
    for (const { code, stdout } of answers) {
      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toEqual({ long: 'x'.repeat(200_000) });
    }
    expect(asked).toEqual([1, 2].map(() => ['PreToolUse', input]));
    const socket = await readFile(join(home, '.yoke-run/socket'), 'utf8');
    await relay.stop();
    await expect(access(socket)).rejects.toThrow();
    expect(await ask(command, '{}')).toEqual({ code: 1, stdout: '' });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
