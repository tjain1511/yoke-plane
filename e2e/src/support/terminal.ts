import { type AccessOpened, AccessServerFrame } from '@yoke/contracts';
import type { Browser } from './browser.ts';

/** One end of a terminal, as the web app has it. */
export function watchTerminal(
  browser: Browser,
  opened: AccessOpened,
  connection: { at?: string; origin?: string } = {},
) {
  const seen = { text: '', frames: [] as AccessServerFrame[], status: 0, closed: false };
  const socket = browser.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`, connection);
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) seen.text += data.toString();
    else seen.frames.push(AccessServerFrame.parse(JSON.parse(data.toString())));
  });
  socket.on('unexpected-response', (_request, response) => {
    seen.status = response.statusCode ?? 0;
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    seen.closed = true;
  });
  return {
    seen,
    type: (text: string) => {
      socket.send(Buffer.from(text), { binary: true });
    },
  };
}
