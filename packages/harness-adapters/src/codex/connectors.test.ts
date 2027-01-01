import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { deliver, giveBack, lend } from './connectors.ts';
import { ownDirectory } from './own-servers.ts';
import { keyOf } from './server-entry.ts';

const entry = (name: string, token: string) => ({
  ...{ server_name: name, server_url: `https://${name}.example.test/mcp`, client_id: 'synthetic' },
  ...{ access_token: `access-${token}`, refresh_token: `refresh-${token}`, expires_at: 1 },
});
const key = (name: string) => keyOf({ name, url: `https://${name}.example.test/mcp` });
const connector = (token: string) => ({
  ...{ id: '018f0000-0000-7000-8000-000000000001', name: 'designs', url: 'https://designs.example.test/mcp' },
  credential: JSON.stringify({ key: key('designs'), entry: entry('designs', token) }),
  ...{ version: 1, expiresAt: null },
});

let place: { workdir: string };
let own: string;
let ofTurn: string;
beforeEach(async () => {
  place = { workdir: await mkdtemp(join(tmpdir(), 'yoke-lent-')) };
  own = join(ownDirectory(place), '.credentials.json');
  ofTurn = join(place.workdir, '.yoke/harness/codex/.codex/.credentials.json');
  await mkdir(ownDirectory(place), { recursive: true });
  await write(own, { [key('mine')]: entry('mine', '1'), [key('other')]: entry('other', '1') });
});
afterEach(() => rm(place.workdir, { recursive: true, force: true }));
const write = (path: string, value: unknown) => writeFile(path, JSON.stringify(value));
const read = async (path: string) =>
  JSON.parse(await readFile(path, 'utf8').catch(() => 'null')) as Record<string, unknown> | null;

it('has the key that Codex gives an entry', () => {
  expect(keyOf({ name: 'designs', url: 'http://127.0.0.1:42121/mcp' })).toBe('designs|6df968289ce24192');
});

it('gives a turn what it uses, and takes back only what Codex renewed', async () => {
  await lend(place, ['mine'], [connector('1')]);
  expect(Object.keys((await read(ofTurn)) ?? {})).toEqual([key('mine'), key('designs')]);

  // Codex renews the one, and the platform the other.
  await write(ofTurn, { ...(await read(ofTurn)), [key('mine')]: entry('mine', '2') });
  await deliver(place, [connector('2')]);
  expect(await read(ofTurn)).toEqual({
    [key('mine')]: entry('mine', '2'),
    [key('designs')]: entry('designs', '2'),
  });

  await giveBack(place);
  expect(await read(ofTurn)).toBeNull();
  expect(await read(own)).toEqual({
    [key('mine')]: entry('mine', '2'),
    [key('other')]: entry('other', '1'),
  });
  await giveBack(place);
});

it('leaves a sign-in that somebody made or removed meanwhile', async () => {
  for (const meanwhile of [{ [key('mine')]: entry('mine', 'by-hand') }, {}]) {
    await write(own, { [key('mine')]: entry('mine', '1') });
    await lend(place, ['mine'], []);
    await write(ofTurn, { [key('mine')]: entry('mine', '2') });
    await write(own, meanwhile);
    await giveBack(place);
    expect(await read(own)).toEqual(meanwhile);
  }
});
