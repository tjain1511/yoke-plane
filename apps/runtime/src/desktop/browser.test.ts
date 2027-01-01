import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { SessionBrowser } from './browser.ts';

it('tells an agent to come back while the browser is being installed, and lets a link wait', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yoke-browser-'));
  await mkdir(join(root, 'user'));
  await writeFile(join(root, 'browser'), 'installing');
  await writeFile(
    join(root, 'firefox'),
    "#!/bin/sh\necho 'WebDriver BiDi listening on ws://127.0.0.1:44556' >&2\nexec sleep 600\n",
    { mode: 0o755 },
  );
  const browser = new SessionBrowser(300);
  onTestFinished(async () => {
    browser.close();
    await rm(root, { recursive: true, force: true });
  });
  await browser.listen(root, () => Promise.resolve({ PATH: `${root}:/bin:/usr/bin`, HOME: root }));
  const ask = async (request: object) => {
    const socket = connect(join(root, 'user/browser.sock'));
    socket.write(`${JSON.stringify(request)}\n`);
    let result = '';
    for await (const bytes of socket) result += String(bytes);
    return result;
  };
  const link = ask({ kind: 'open', text: 'https://example.test/' });
  expect(await ask({ kind: 'use' })).toBe('starting');
  await writeFile(join(root, 'browser'), 'ready');
  expect(await link).toBe('44556');
  expect(await ask({ kind: 'use' })).toBe('44556');
});
