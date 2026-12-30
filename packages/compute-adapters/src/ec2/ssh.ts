import { createHash } from 'node:crypto';
import ssh2, { type Client, type ConnectConfig } from 'ssh2';
import type { MachineShell, Outcome, Script } from '../bootstrap.ts';
import { ComputeTimeoutError } from '../errors.ts';
import type { SshKey } from './keys.ts';

const UPLOAD_TIMEOUT_MS = 120_000;

export interface SshTarget {
  host: string;
  port: number;
  username: string;
  loginKey: SshKey;
  /** The only host key that is accepted. */
  hostKey: SshKey;
  timeoutMs: number;
}

/** A connection was made, but not to the machine, or it did not let us in. */
export class SshRefusedError extends Error {
  override readonly name = 'SshRefusedError';
}

export interface SshConnection {
  shell: MachineShell;
  close(): void;
}

export function connect(target: SshTarget): Promise<SshConnection> {
  const { host, port, username, loginKey, hostKey, timeoutMs } = target;
  const expected = Buffer.from(hostKey.publicKey.split(' ')[1] ?? '', 'base64');
  const client = new ssh2.Client();
  let strange = false;
  const settings: ConnectConfig = {
    host,
    port,
    username,
    privateKey: loginKey.privateKey,
    readyTimeout: timeoutMs,
    keepaliveInterval: 10_000,
    keepaliveCountMax: 3,
    algorithms: { serverHostKey: ['ssh-ed25519'] },
    // Nothing secret is sent before this has agreed.
    hostVerifier: (key: Buffer) => {
      strange = !digest(key).equals(digest(expected));
      return !strange;
    },
  };
  return new Promise((resolve, reject) => {
    client.once('ready', () => {
      // Whatever ends the connection later also ends the command that waits for it.
      client.removeListener('error', fail);
      client.on('error', () => client.end());
      resolve({ shell: shellOn(client), close: () => client.end() });
    });
    const fail = (error: Error & { level?: string }) => {
      client.destroy();
      if (strange) reject(new SshRefusedError('the machine shows another host key than it was given'));
      else if (error.level === 'client-authentication') reject(new SshRefusedError('the login was refused'));
      else reject(error);
    };
    client.on('error', fail);
    client.connect(settings);
  });
}

const digest = (key: Buffer): Buffer => createHash('sha256').update(key).digest();
const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Runs `command` with `input` as its standard input. */
function run(
  client: Client,
  command: string,
  input: string | Uint8Array,
  timeoutMs: number,
): Promise<Outcome> {
  return new Promise((resolve) => {
    const output = { stdout: '', stderr: '' };
    const finish = (exitCode: number | null, reason?: string) => {
      clearTimeout(timer);
      client.removeListener('close', lost);
      resolve({ exitCode, reason, ...output });
    };
    const lost = () => {
      finish(null, 'the connection was lost');
    };
    const timer = setTimeout(() => {
      finish(null, 'timed out');
    }, timeoutMs);
    client.once('close', lost);
    client.exec(command, (error, channel) => {
      if (error) {
        finish(null, 'the connection was lost');
        return;
      }
      channel.on('data', (data: Buffer) => (output.stdout += data.toString()));
      channel.stderr.on('data', (data: Buffer) => (output.stderr += data.toString()));
      // A command that a signal ended has no code.
      channel.on('close', (code: number | null | undefined) => {
        finish(code ?? null, 'ended without an exit code');
      });
      // The command may end without reading everything.
      channel.on('error', () => undefined);
      channel.end(input);
    });
  });
}

const shellOn = (client: Client): MachineShell => ({
  /**
   * The script and its variables arrive on standard input, because command lines are visible to
   * everyone in the machine. It is read completely first, so that no command in it reads the rest.
   */
  run: ({ command, env }: Script, timeoutMs) => {
    const variables = Object.entries(env).map(([name, value]) => `export ${name}=${quote(value)}\n`);
    return run(
      client,
      `sudo -n sh -c 'script=$(cat) && eval "$script"'`,
      variables.join('') + command,
      timeoutMs,
    );
  },
  async upload(path, content) {
    const target = quote(path);
    const script = `umask 022 && rm -f ${target} && cat > ${target}`;
    const { exitCode, stderr, reason } = await run(
      client,
      `sudo -n sh -c ${quote(script)}`,
      content,
      UPLOAD_TIMEOUT_MS,
    );
    if (exitCode === null) throw new ComputeTimeoutError(`the upload did not finish: ${reason ?? ''}`);
    if (exitCode !== 0) throw new Error(`the upload failed with ${String(exitCode)}: ${stderr.slice(-300)}`);
  },
});
