import { type ListeningPort, MAX_LISTENING_PORTS } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { accessEnd } from './access.ts';
import {
  afterServer,
  pageListens,
  SERVER_GRACE_SECONDS,
  type ServedPage,
  serverGoneAt,
} from './page-servers.ts';
import { resolveSettings } from './settings.ts';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1_000);
const on = (...ports: number[]): ListeningPort[] => ports.map((port) => ({ port, process: 'node' }));
const page = (change: Partial<ServedPage> = {}): ServedPage => ({
  port: 3000,
  followsServer: true,
  serverGoneAt: null,
  ...change,
});

describe('since when the server of a page is gone', () => {
  const after = (one: ServedPage, listening: ListeningPort[], announcedPorts: number[] = []) =>
    serverGoneAt(one, { listening, announcedPorts }, at(10));

  it('is when the machine first said so, until it is back', () => {
    expect(after(page(), on(3000))).toBeNull();
    expect(after(page(), on(3001))).toEqual(at(10));
    expect(after(page({ serverGoneAt: at(5) }), [])).toEqual(at(5));
    expect(after(page({ serverGoneAt: at(5) }), on(3000))).toBeNull();
  });

  it('is not known of a port that somebody opened and on which nothing was ever seen', () => {
    const byHand = page({ followsServer: false });
    expect(after(byHand, [])).toBeNull();
    expect(after(byHand, [], [3000])).toEqual(at(10));
  });

  it('is not told by a list that is full', () => {
    const full = on(...Array.from({ length: MAX_LISTENING_PORTS }, (_, index) => 4000 + index));
    expect(after(page(), full)).toBeNull();
  });
});

describe('a page whose server does not come back', () => {
  const gone = { serverGoneAt: at(0) };
  const soon = at(SERVER_GRACE_SECONDS - 1);
  const late = at(SERVER_GRACE_SECONDS);

  it('ends with its server, or stays and is private', () => {
    for (const isPublic of [true, false]) {
      expect(afterServer({ ...gone, followsServer: true, isPublic }, soon)).toBeNull();
      expect(afterServer({ ...gone, followsServer: true, isPublic }, late)).toBe('end');
    }
    expect(afterServer({ ...gone, followsServer: false, isPublic: true }, soon)).toBeNull();
    expect(afterServer({ ...gone, followsServer: false, isPublic: true }, late)).toBe('make_private');
    expect(afterServer({ ...gone, followsServer: false, isPublic: false }, late)).toBeNull();
    expect(afterServer({ serverGoneAt: null, followsServer: true, isPublic: true }, late)).toBeNull();
  });

  it('has a reason of its own, after all others', () => {
    const end = (status: 'running' | 'paused', now: Date) =>
      accessEnd({
        now,
        grant: {
          ...{ expiresAt: at(1_000), endReason: null, machineId: 'machine' },
          ...{ followsServer: true, serverGoneAt: at(0) },
        },
        signedIn: true,
        request: {
          actor: { userId: 'me', role: 'member' },
          session: { ownerUserId: 'me', projectId: 'p', status: 'open' },
          machine: { id: 'machine', status, access: ['port'] },
          settings: resolveSettings([]),
          ...{ kind: 'page', port: 3000 },
        },
      });
    expect(end('running', soon)).toBeNull();
    expect(end('running', late)).toBe('server_stopped');
    expect(end('paused', late)).toBe('machine_paused');
  });
});

it('says whether something listens, and does not guess', () => {
  const machine = { status: 'running', directory: '/work', listening: on(3000), announcedPorts: [] };
  const byHand = (port: number) => page({ port, followsServer: false });
  expect(pageListens(page(), machine)).toBe(true);
  expect(pageListens(byHand(8080), machine)).toBe(false);
  // Machines do not report these.
  expect(pageListens(byHand(22), machine)).toBeNull();
  expect(pageListens(byHand(40_000), machine)).toBeNull();
  expect(pageListens({ ...byHand(40_000), serverGoneAt: at(0) }, machine)).toBe(false);
  expect(pageListens(byHand(8080), { ...machine, directory: null })).toBeNull();
  // What it said last is not true of a machine that sleeps.
  expect(pageListens(page(), { ...machine, status: 'paused' })).toBe(false);
  expect(pageListens(page(), undefined)).toBe(false);
});
