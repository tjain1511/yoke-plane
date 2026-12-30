import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { ChildCommands } from './child-commands.ts';

const start = (line: string) =>
  spawn('/bin/sh', ['-c', line], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });

it.runIf(existsSync('/proc/self/stat'))(
  'ends one command with all that it started, and no other',
  async () => {
    const [one, other] = [start('echo 1; sleep 30; echo 2'), start('echo 1; sleep 31; echo 2')];
    await Promise.all([once(one.stdout, 'data'), once(other.stdout, 'data')]);
    const commands = new ChildCommands(process.pid);
    // Two are unknown, and neither was started like this.
    expect(commands.claim('something else')).toBeUndefined();
    const end = commands.claim('echo 1; sleep 30; echo 2');
    end?.();
    expect(await once(one, 'exit')).toEqual([null, 'SIGTERM']);
    await sleep(50);
    expect(other.exitCode).toBeNull();
    // The only one that is left, however it is called by now.
    commands.claim('something else')?.();
    expect(await once(other, 'exit')).toEqual([null, 'SIGTERM']);
  },
);
