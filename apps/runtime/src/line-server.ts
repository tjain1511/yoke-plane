import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface LineServer {
  /** The path of its socket. */
  address: string;
  close: () => Promise<void>;
}

/**
 * Answers programs on this machine: one line of JSON in, one value of JSON out. Only the user of the
 * runtime can reach it. `answer` gets whatever was sent and never rejects.
 */
export async function openLineServer(
  answer: (line: string) => Promise<unknown>,
  maxChars: number,
): Promise<LineServer> {
  // Only its owner can enter this directory. The address of a socket has to be short.
  const directory = await mkdtemp(join(tmpdir(), 'yoke-git-'));
  const address = join(directory, 's');
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.setEncoding('utf8');
    let text = '';
    const onData = (chunk: string) => {
      text += chunk;
      if (text.length > maxChars) socket.destroy();
      if (!text.includes('\n')) return;
      socket.off('data', onData);
      void answer(text).then((value) => socket.end(JSON.stringify(value)));
    };
    socket.on('data', onData);
  });
  server.listen(address);
  await once(server, 'listening');
  return {
    address,
    close: async () => {
      server.close();
      for (const socket of sockets) socket.destroy();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** A value for a shell. */
export const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
