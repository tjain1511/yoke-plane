import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseObject, type JsonObject } from './json-lines.ts';
import { RUN } from './plugins.ts';

/**
 * For harnesses whose hooks can only be commands: a command that passes on what it is told, and prints the
 * answer. So the hooks of plugins run in one place, with one set of rules, whatever the harness is.
 */
const RELAY = `import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
const parts = [];
for await (const part of process.stdin) parts.push(part);
const socket = connect(readFileSync(new URL('socket', import.meta.url), 'utf8'));
socket.on('error', () => { process.exitCode = 1; });
socket.pipe(process.stdout);
socket.end(JSON.stringify({ event: process.argv[2], input: Buffer.concat(parts).toString() }));
`;

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
const relayFile = (home: string) => join(home, RUN, 'relay.mjs');
export const relayCommand = (home: string, event: string): string =>
  [process.execPath, relayFile(home), event].map(quoted).join(' ');

export async function writeRelay(home: string): Promise<void> {
  await mkdir(join(home, RUN), { recursive: true, mode: 0o700 });
  await writeFile(relayFile(home), RELAY, { mode: 0o600 });
}

export class HookRelay {
  readonly #server: Server;
  readonly #directory: string;

  private constructor(server: Server, directory: string) {
    this.#server = server;
    this.#directory = directory;
  }

  /** Answers for as long as the turn runs. The socket is where nobody else can reach it. */
  static async start(
    home: string,
    answer: (event: string, input: JsonObject) => Promise<JsonObject>,
  ): Promise<HookRelay> {
    // Not in HOME, whose path may be longer than that of a socket can be.
    const directory = await mkdtemp(join(tmpdir(), 'yoke-hooks-'));
    const path = join(directory, 's');
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      void reply(socket, answer);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(path, resolve);
    });
    await writeFile(join(home, RUN, 'socket'), path, { mode: 0o600 });
    return new HookRelay(server, directory);
  }

  async stop(): Promise<void> {
    this.#server.close();
    await rm(this.#directory, { recursive: true, force: true });
  }
}

async function reply(
  socket: Socket,
  answer: (event: string, input: JsonObject) => Promise<JsonObject>,
): Promise<void> {
  try {
    // Not as an iterable, which closes a socket for writing too once it has been read.
    const text = await new Promise<string>((resolve, reject) => {
      let read = '';
      socket
        .setEncoding('utf8')
        .on('data', (part: string) => {
          read += part;
        })
        .on('end', () => {
          resolve(read);
        })
        .on('error', reject);
    });
    const { event, input } = parseObject(text) ?? {};
    const given = parseObject(typeof input === 'string' ? input : '') ?? {};
    socket.end(JSON.stringify(await answer(String(event), given)));
  } catch {
    socket.destroy();
  }
}
