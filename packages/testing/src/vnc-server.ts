/**
 * Stands in for the programs of a desktop where the image has none. `installFakeDesktop` puts commands
 * with their names into a directory for the PATH. `Xvnc` is this file: it takes the few options that the
 * runtime gives, asks for a password as the real one does, and shows one colour, which a key changes.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAKE_SCREEN = { width: 320, height: 200, colour: '#204080' };
/** Any key, pressed by somebody who may, gives the screen this colour. */
export const FAKE_PRESSED = '#a03060';

export async function installFakeDesktop(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const commands = {
    Xvnc: `exec ${process.execPath} --no-warnings ${fileURLToPath(import.meta.url)} "$@"`,
    jwm: 'exec sleep 600',
    xterm: 'exec sleep 600',
    // Remembers what was set, for the server.
    vncconfig: `echo "$*" >>${directory}/clipboard`,
  };
  for (const [name, command] of Object.entries(commands)) {
    await writeFile(join(directory, name), `#!/bin/sh\n${command}\n`);
    await chmod(join(directory, name), 0o755);
  }
}

const reversed = (byte: number) =>
  Number.parseInt(byte.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
const tripled = (key: Buffer) => {
  const single = Buffer.from(key.map(reversed));
  return Buffer.concat([single, single, single]);
};
function encrypted(key: Buffer, data: Buffer): Buffer {
  const cipher = createCipheriv('des-ede3-ecb', tripled(key), null).setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}
/** The file hides its passwords behind a key that everybody knows. */
function passwordFrom(block: Buffer): Buffer {
  const key = Buffer.from([23, 82, 107, 6, 35, 78, 88, 7]);
  const cipher = createDecipheriv('des-ede3-ecb', tripled(key), null).setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

function serve(socket: Socket, isRight: (challenge: Buffer, answer: Buffer) => 'drive' | 'watch' | null) {
  const { width, height } = FAKE_SCREEN;
  let buffer = Buffer.alloc(0);
  let colour = Number.parseInt(FAKE_SCREEN.colour.slice(1), 16);
  let role: 'drive' | 'watch' | null = null;
  /** An unanswered request for changes. */
  let isWaiting = false;
  const challenge = randomBytes(16);
  const show = () => {
    const head = Buffer.alloc(16);
    head.writeUInt16BE(1, 2);
    head.writeUInt16BE(width, 8);
    head.writeUInt16BE(height, 10);
    const pixels = Buffer.alloc(width * height * 4);
    for (let at = 0; at < pixels.length; at += 4) pixels.writeUInt32LE(colour, at);
    socket.write(Buffer.concat([head, pixels]));
  };
  function* conversation(): Generator<number, void, Buffer> {
    yield 12;
    socket.write(Buffer.from([1, 2]));
    yield 1;
    socket.write(challenge);
    role = isRight(challenge, yield 16);
    socket.write(Buffer.from([0, 0, 0, role ? 0 : 1]));
    if (!role) return;
    yield 1;
    const init = Buffer.alloc(24 + 4);
    init.writeUInt16BE(width, 0);
    init.writeUInt16BE(height, 2);
    init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0], 4);
    init.writeUInt32BE(4, 20);
    init.write('fake', 24);
    socket.write(init);
    for (;;) {
      const [kind] = yield 1;
      if (kind === 0) yield 19;
      else if (kind === 2) yield (yield 3).readUInt16BE(1) * 4;
      else if (kind === 3) {
        if ((yield 9)[0] === 0) show();
        else isWaiting = true;
      } else if (kind === 4) {
        yield 7;
        if (role !== 'drive') continue;
        colour = Number.parseInt(FAKE_PRESSED.slice(1), 16);
        if (isWaiting) show();
        isWaiting = false;
      } else if (kind === 5) yield 5;
      else if (kind === 6) {
        const text = yield (yield 7).readUInt32BE(3);
        const head = Buffer.from([3, 0, 0, 0, 0, 0, 0, 0]);
        head.writeUInt32BE(text.length, 4);
        if (role === 'drive') socket.write(Buffer.concat([head, text]));
      } else {
        // Such as a wish for another size.
        socket.destroy();
        return;
      }
    }
  }
  socket.write('RFB 003.008\n');
  const steps = conversation();
  let wanted = steps.next().value ?? Infinity;
  socket.on('error', () => undefined);
  socket.on('data', (data) => {
    buffer = Buffer.concat([buffer, Buffer.from(data)]);
    while (buffer.length >= wanted) {
      const taken = buffer.subarray(0, wanted);
      buffer = buffer.subarray(wanted);
      wanted = steps.next(taken).value ?? Infinity;
    }
  });
}

function main(options: string[]): void {
  const valueOf = (name: string) => options[options.indexOf(name) + 1] ?? '';
  const file = readFileSync(valueOf('-PasswordFile'));
  const server = createServer((socket) => {
    serve(socket, (challenge, answer) => {
      for (const [index, role] of (['drive', 'watch'] as const).entries()) {
        const password = passwordFrom(file.subarray(index * 8, index * 8 + 8));
        if (encrypted(password, challenge).equals(answer)) return role;
      }
      return null;
    });
  });
  process.umask(0o077);
  server.listen(valueOf('-rfbunixpath'), () => {
    const log = process.env['YOKE_FAKE_VNC_LOG'];
    if (log) appendFileSync(log, `${options.join(' ')}\n`);
    writeSync(Number(valueOf('-displayfd')), '7\n');
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
