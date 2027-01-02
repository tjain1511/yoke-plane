import { spawn } from 'node:child_process';
import { once } from 'node:events';

/** The client of OpenSSH, straight to the port of the api, as from the computer of a person. */
export function openssh(username: string, command: string) {
  const options = ['StrictHostKeyChecking=no', 'UserKnownHostsFile=/dev/null', 'LogLevel=ERROR'];
  const program = spawn('ssh', [
    ...['-F', 'none', '-T', '-p', '2222', ...options.flatMap((option) => ['-o', option])],
    `${username}@api`,
    command,
  ]);
  const seen = { out: '', err: '' };
  program.stdout.on('data', (data: Buffer) => (seen.out += data.toString()));
  program.stderr.on('data', (data: Buffer) => (seen.err += data.toString()));
  return { seen, ended: once(program, 'close').then(([code]) => code as number | null) };
}

/** A command on the machine, outside of any turn. */
export async function onMachine(username: string, command: string): Promise<string> {
  const { seen, ended } = openssh(username, command);
  const code = await ended;
  if (code !== 0) throw new Error(`the command ended with ${String(code)}: ${seen.err}`);
  return seen.out.trim();
}
