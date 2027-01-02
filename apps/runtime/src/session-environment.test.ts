import { execFile, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { EnvironmentSet } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { CredentialsAnswer } from './credential-endpoint.ts';
import { createLogger } from './logger.ts';
import { Redactor } from './redactor.ts';
import { SessionEnvironment } from './session-environment.ts';

const run = promisify(execFile);
const SECRET = `synthetic-'value"$(echo no)`;

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'environment-'));
  for (const name of ['home', 'work', 'memory']) mkdirSync(join(root, name));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const at = (...path: string[]) => join(root, ...path);
let revision = 0;
const set = (values: Record<string, string>, more: Partial<EnvironmentSet> = {}): EnvironmentSet => ({
  type: 'environment.set',
  revision: ++revision,
  variables: Object.entries(values).map(([name, value]) => ({ name, value, expiresAt: null })),
  aws: null,
  git: null,
  notices: [],
  ...more,
});

function open({
  askForAws = () => Promise.resolve<CredentialsAnswer>({ ok: false, error: 'nobody asked for it' }),
  isInMemory = (): boolean => true,
} = {}) {
  const written: string[] = [];
  const redactor = new Redactor();
  const environment = new SessionEnvironment({
    ...{ workdir: at('work'), home: at('home'), redactor, askForAws, isInMemory },
    log: createLogger('trace', redactor, (line) => written.push(line)),
    memoryDirectories: [at('memory')],
  });
  environment.start();
  environment.expect();
  onTestFinished(() => environment.close());
  return { environment, redactor, written };
}

/** The image of the tests has them apart, because its own shell is a simpler one. */
const shells = ['/opt/yoke/shells', '/bin', '/usr/bin'].find((path) => existsSync(join(path, 'bash'))) ?? '';
const zsh = [shells, '/bin', '/usr/bin'].map((path) => join(path, 'zsh')).find((path) => existsSync(path));

/** Like a program that knows nothing of the session, such as the server of an editor. */
const outside = () => ({ PATH: `${shells}:${process.env['PATH'] ?? ''}`, HOME: at('home') });
const shell = async (program: string, args: string[], env: Record<string, string> = outside()) =>
  (
    await run(program.includes('/') || program === 'sh' ? program : join(shells, program), args, {
      env,
      cwd: at('work'),
    })
  ).stdout;
const directory = () => {
  const [name = ''] = readdirSync(at('memory'));
  return at('memory', name);
};
const file = () => readFileSync(join(directory(), 'environment.sh'), 'utf8');

/** A shell at which somebody types. */
function interactive(program = join(shells, 'bash'), args = ['--norc', '--noprofile', '-i']) {
  const child = spawn(program, args, { env: outside(), cwd: at('work') });
  let [output, errors] = ['', ''];
  child.stdout.on('data', (chunk) => (output += String(chunk)));
  child.stderr.on('data', (chunk) => (errors += String(chunk)));
  onTestFinished(() => void child.kill('SIGKILL'));
  let count = 0;
  const type = async (line: string) => {
    const mark = `done-${String(++count)}`;
    const from = output.length;
    child.stdin.write(`${line}\necho ${mark}\n`);
    await vi.waitFor(() => {
      expect(output.slice(from)).toContain(mark);
    });
    return output.slice(from, output.indexOf(mark, from)).trim();
  };
  return { type, errors: () => errors, write: (line: string) => child.stdin.write(line) };
}

describe('the values of a session on its machine', () => {
  it('are in memory, for the user of the session alone', async () => {
    const { environment, written } = open();
    await environment.apply(set({ API_KEY: SECRET }));

    expect(statSync(directory()).mode & 0o777).toBe(0o700);
    expect(statSync(join(directory(), 'environment.sh')).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory())).toEqual(['environment.sh']);
    expect(environment.variables).toMatchObject({ API_KEY: SECRET });
    // A turn gets the values of its connections by itself, or goes without.
    expect(environment.turnVariables).not.toHaveProperty('API_KEY');
    expect(environment.turnVariables).toHaveProperty('BASH_ENV');
    // Nothing of it is on a disk or in a log.
    for (const path of [at('home'), at('work')]) {
      const { stdout } = await run('grep', ['-rlF', 'synthetic-', path]).catch(() => ({ stdout: '' }));
      expect(stdout).toBe('');
    }
    expect(written.join('')).not.toContain('synthetic-');
  });

  it('reach every shell that somebody starts', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: SECRET }));
    const print = 'printf %s "$API_KEY"';
    expect(await shell('bash', ['-l', '-c', print])).toBe(SECRET);
    expect(await shell('sh', ['-l', '-c', print])).toBe(SECRET);
    expect(await shell('bash', ['-c', print], { ...outside(), ...environment.variables })).toBe(SECRET);
    const typed = interactive();
    expect(await typed.type(`. ${at('home', '.bashrc')}; ${print}; echo`)).toBe(SECRET);
  });

  it('reach a shell that is open when they change, right before its next command', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: 'first', KEPT: 'one' }));
    const typed = interactive();
    await typed.type(`. ${at('home', '.bashrc')}`);
    expect(await typed.type('echo $API_KEY')).toBe('first');
    await typed.type('export KEPT=by-hand');

    await environment.apply(set({ API_KEY: 'second', KEPT: 'one' }));
    expect(await typed.type('echo $API_KEY $KEPT')).toBe('second by-hand');

    await environment.apply(set({ KEPT: 'one' }));
    expect(await typed.type('echo "[$API_KEY]" $KEPT')).toBe('[] by-hand');
  });

  it.runIf(zsh)('reach zsh in the same ways', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: 'first' }));
    expect(await shell(zsh ?? '', ['-c', 'echo $API_KEY'])).toBe('first\n');
    const typed = interactive(zsh, ['-i']);
    expect(await typed.type('echo $API_KEY')).toContain('first');
    await environment.apply(set({ API_KEY: 'second' }));
    expect(await typed.type('echo $API_KEY')).toContain('second');
  });

  it('do not disturb what the prompt and the last command say', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: 'first' }));
    writeFileSync(
      at('home', '.bashrc'),
      `PROMPT_COMMAND='true;'\n${readFileSync(at('home', '.bashrc'), 'utf8')}`,
    );
    const typed = interactive();
    await typed.type(`. ${at('home', '.bashrc')}`);
    typed.write('false\n');
    expect(await typed.type('echo $?')).toBe('1');
    typed.write('true last-word\n');
    expect(await typed.type('echo $_')).toBe('last-word');
    expect(typed.errors()).not.toMatch(/error|not found/);
  });

  it('leave alone what somebody set for one command', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: 'first' }));
    const env = { ...outside(), ...environment.variables };
    expect(await shell('bash', ['-c', `API_KEY=other bash -c 'echo $API_KEY'`], env)).toBe('other\n');
  });

  it('follow a change in a program that started before it', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: 'first', GONE: 'soon' }));
    const env = { ...outside(), ...environment.variables };
    await environment.apply(set({ API_KEY: 'second' }));
    expect(await shell('bash', ['-c', 'echo "$API_KEY" "[$GONE]"'], env)).toBe('second []\n');
  });

  it('say once at a prompt what is missing, and nothing to a script', async () => {
    const { environment } = open();
    const notice = `Sign in again: https://yoke.example.test/it's`;
    await environment.apply(set({}, { notices: [notice] }));
    const { stderr } = await run(join(shells, 'bash'), ['-l', '-c', 'true'], { env: outside() });
    expect(stderr).toBe('');
    const typed = interactive();
    await typed.type(`. ${at('home', '.bashrc')}`);
    await typed.type('true');
    expect(typed.errors().split(notice)).toHaveLength(2);
  });

  it('go when they end, when nobody renews them', async () => {
    const { environment } = open();
    const [past, future] = [-1, 60].map((s) => new Date(Date.now() + s * 1000).toISOString());
    const variables = [
      { name: 'ENDED', value: 'synthetic-ended', expiresAt: past ?? null },
      { name: 'GOOD', value: 'synthetic-good', expiresAt: future ?? null },
    ];
    await environment.apply(set({}, { variables }));
    environment.check(true);
    await vi.waitFor(() => {
      expect(environment.variables).not.toHaveProperty('ENDED');
    });
    expect(environment.variables).toHaveProperty('GOOD');
    expect(file()).not.toContain('synthetic-ended');
  });

  it('go when the control plane is away for too long', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: SECRET }));
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    environment.check(false);
    vi.advanceTimersByTime(14 * 60_000);
    environment.check(false);
    await environment.ready();
    expect(environment.variables).toHaveProperty('API_KEY');
    vi.advanceTimersByTime(2 * 60_000);
    environment.check(false);
    await vi.waitFor(() => {
      expect(environment.variables).not.toHaveProperty('API_KEY');
    });
    expect(file()).not.toContain('synthetic-');
  });

  it('leave no trace after a pause and after the end', async () => {
    const { environment } = open();
    await environment.apply(set({ API_KEY: SECRET }, { aws: { region: 'eu-central-1' } }));
    expect(existsSync(join(directory(), 'aws', 'endpoint.json'))).toBe(true);
    await environment.clear('a test');
    expect(file()).not.toContain('synthetic-');
    expect(readdirSync(directory())).toEqual(['environment.sh']);
    await environment.close();
    expect(readdirSync(at('memory'))).toEqual([]);
    // Shells still start.
    expect(await shell('bash', ['-l', '-c', 'echo fine'])).toBe('fine\n');
  });

  it('are only given to what the runtime starts where no file system is in memory', async () => {
    const { environment } = open({ isInMemory: () => false });
    await environment.apply(set({ API_KEY: SECRET }, { aws: { region: null } }));
    expect(environment.variables).toMatchObject({ API_KEY: SECRET });
    expect(environment.variables).not.toHaveProperty('BASH_ENV');
    expect(readdirSync(at('memory'))).toEqual([]);
    expect(readdirSync(at('home'))).toEqual([]);
  });

  it('have shells wait for them, but not for ever', async () => {
    const { environment } = open();
    let isReady = false;
    const ready = environment.ready().then(() => (isReady = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(isReady).toBe(false);
    await environment.apply(set({ API_KEY: 'first' }));
    await ready;
    await environment.ready();
  });
});

describe('the start-up files of the shells', () => {
  it('keep what the person wrote, however often the runtime starts', () => {
    writeFileSync(at('home', '.bashrc'), 'alias ll="ls -l"\n');
    writeFileSync(at('home', '.bash_profile'), 'echo mine\n');
    open();
    const once = readFileSync(at('home', '.bashrc'), 'utf8');
    open();
    expect(readFileSync(at('home', '.bashrc'), 'utf8')).toBe(once);
    expect(once).toMatch(/alias ll="ls -l"\n$/);
    expect(readFileSync(at('home', '.bash_profile'), 'utf8')).toMatch(/load\.sh.*\n.*\necho mine\n$/);
    expect(existsSync(at('home', '.profile'))).toBe(false);
  });
});

describe('AWS programs', () => {
  const askForAws = () =>
    Promise.resolve<CredentialsAnswer>({
      ok: true,
      values: { AWS_ACCESS_KEY_ID: 'synthetic-id', AWS_SECRET_ACCESS_KEY: 'synthetic-key' },
      expiresAt: null,
    });

  /** What a program does with `credential_process`. */
  const keys = async (env: Record<string, string>) => {
    const config = readFileSync(env['AWS_CONFIG_FILE'] ?? '', 'utf8');
    const [, program = '', script = ''] = /credential_process = "(.*)" "(.*)"/.exec(config) ?? [];
    return run(program, [script], { env: outside() });
  };

  it('get current keys from the runtime whenever they ask, without any in a file', async () => {
    const { environment } = open({ askForAws });
    await environment.apply(set({}, { aws: { region: 'eu-central-1' } }));
    const { variables } = environment;
    expect(variables).toMatchObject({ AWS_REGION: 'eu-central-1' });
    expect(JSON.parse((await keys(variables)).stdout)).toMatchObject({ AccessKeyId: 'synthetic-id' });
    const { stdout } = await run('grep', ['-rlF', 'synthetic-', directory()]).catch(() => ({ stdout: '' }));
    expect(stdout).toBe('');
  });

  it('say why there are none', async () => {
    const error = 'the sign-in has expired';
    const { environment } = open({ askForAws: () => Promise.resolve({ ok: false, error }) });
    await environment.apply(set({}, { aws: { region: null } }));
    await expect(keys(environment.variables)).rejects.toMatchObject({ stderr: `yoke: ${error}\n` });
  });

  it('keep the configuration of the person', async () => {
    const { environment } = open({ askForAws });
    mkdirSync(at('home', '.aws'));
    writeFileSync(at('home', '.aws', 'config'), '[default]\n');
    await environment.apply(set({}, { aws: { region: null } }));
    expect(environment.variables).not.toHaveProperty('AWS_CONFIG_FILE');
    expect(await shell('bash', ['-l', '-c', 'echo "[$AWS_CONFIG_FILE]"'])).toBe('[]\n');
  });
});

describe('git', () => {
  const git = { url: 'https://git.example.test', username: 'x-access-token' };
  const fill = async (env: Record<string, string>) => {
    const child = run('git', ['credential', 'fill'], {
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' },
      cwd: at('work'),
    });
    child.child.stdin?.end('protocol=https\nhost=git.example.test\npath=acme/other.git\n\n');
    return (await child).stdout;
  };

  it('signs in with the token that counts now, also from a program of before', async () => {
    const { environment } = open();
    await environment.apply(set({ GITHUB_TOKEN: 'synthetic-one' }, { git }));
    const env = { ...outside(), ...environment.variables };
    expect(await fill(env)).toContain('password=synthetic-one\n');
    await environment.apply(set({ GITHUB_TOKEN: 'synthetic-two' }, { git }));
    const answer = await fill(env);
    expect(answer).toContain('username=x-access-token\n');
    expect(answer).toContain('password=synthetic-two\n');
  });

  it('keeps the configuration that a turn or a person gave it', async () => {
    const { environment } = open();
    const env = {
      ...outside(),
      ...environment.variables,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'Synthetic',
    };
    await environment.apply(set({ GITHUB_TOKEN: 'synthetic-one' }, { git }));
    const print = 'echo "$GIT_CONFIG_KEY_0 $GIT_CONFIG_VALUE_0 $GITHUB_TOKEN"';
    expect(await shell('bash', ['-c', print], env)).toBe('user.name Synthetic synthetic-one\n');
    await environment.apply(set({}));
    expect(await shell('bash', ['-c', print], env)).toBe('user.name Synthetic \n');
  });
});
