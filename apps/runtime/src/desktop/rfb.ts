import { createCipheriv, randomInt } from 'node:crypto';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import { Writable } from 'node:stream';

/**
 * The opening of a VNC connection, RFB 3.8 (RFC 6143). The runtime signs in at the server on this machine
 * and tells the browser that no password is needed: the access grant took its place. The server knows a
 * password for people who use the desktop and one for those who only watch, and holds both to it.
 */

const VERSION = 'RFB 003.008\n';
const NO_AUTHENTICATION = 1;
const VNC_AUTHENTICATION = 2;

/** What the browser hears from a server without a password, all at once, so it costs one round trip. */
const WELCOME = Buffer.from([...Buffer.from(VERSION), 1, NO_AUTHENTICATION, 0, 0, 0, 0]);
/** What it answers: its version, and the one kind of authentication there is. */
const ANSWER_BYTES = VERSION.length + 1;

const reversed = (byte: number): number => {
  let result = 0;
  for (let bit = 0; bit < 8; bit++) if (byte & (1 << bit)) result |= 0x80 >> bit;
  return result;
};

/** VNC's DES, which takes the bits of a key the other way round. Three equal keys make it a single one. */
function encrypt(key: Buffer, blocks: Buffer): Buffer {
  const single = Buffer.from(key.map(reversed));
  const cipher = createCipheriv('des-ede3-ecb', Buffer.concat([single, single, single]), null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(blocks), cipher.final()]);
}

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
/** VNC looks at eight characters, no more. */
export const newVncPassword = (): string =>
  Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/** The key that every VNC server uses for its file of passwords. It hides nothing: the mode of the file does. */
const FILE_KEY = Buffer.from([23, 82, 107, 6, 35, 78, 88, 7]);
/** The content of the file: who has the first password uses the desktop, who has the second one watches. */
export const vncPasswordFile = (passwords: { drive: string; watch: string }): Buffer =>
  encrypt(FILE_KEY, Buffer.from(passwords.drive + passwords.watch, 'latin1'));

async function take(socket: Socket, length: number, signal: AbortSignal): Promise<Buffer> {
  for (;;) {
    const chunk = socket.read(length) as Buffer | null;
    if (chunk?.length === length) return chunk;
    if (chunk || socket.destroyed || socket.readableEnded) throw new Error('the VNC server hung up');
    await once(socket, 'readable', { signal });
  }
}

/** Signs in with a password, on a socket that nobody reads yet. */
async function signIn(socket: Socket, password: string, signal: AbortSignal): Promise<void> {
  const version = (await take(socket, VERSION.length, signal)).toString('latin1');
  if (!version.startsWith('RFB 003.')) throw new Error('this is no VNC server');
  socket.write(VERSION);
  const [count = 0] = await take(socket, 1, signal);
  if (count === 0) throw new Error('the VNC server refused the connection');
  const kinds = await take(socket, count, signal);
  if (!kinds.includes(VNC_AUTHENTICATION)) throw new Error('the VNC server asks for no password');
  socket.write(Buffer.from([VNC_AUTHENTICATION]));
  socket.write(encrypt(Buffer.from(password, 'latin1'), await take(socket, 16, signal)));
  if ((await take(socket, 4, signal)).readUInt32BE() !== 0) {
    throw new Error('the VNC server refused the password');
  }
}

/** Leaves out the first bytes, which were answered already. */
function without(bytes: number, socket: Socket): Writable {
  let left = bytes;
  return new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      const rest = chunk.subarray(left);
      left -= chunk.length - rest.length;
      // One that is over says so by its end, not here.
      if (rest.length === 0 || socket.destroyed) done();
      else {
        socket.write(rest, () => {
          done();
        });
      }
    },
  });
}

export interface VncConnection {
  input: Writable;
  output: Socket;
}

/** Turns a new connection to the server into one that greets a browser without a password. */
export async function joinVnc(socket: Socket, password: string, signal: AbortSignal): Promise<VncConnection> {
  await signIn(socket, password, signal);
  socket.unshift(WELCOME);
  return { input: without(ANSWER_BYTES, socket), output: socket };
}
