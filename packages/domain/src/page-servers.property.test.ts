import { MAX_LISTENING_PORTS } from '@yoke/contracts';
import { fc } from '@yoke/contracts/testing';
import { describe, expect, it } from 'vitest';
import {
  afterServer,
  pageListens,
  SERVER_GRACE_SECONDS,
  type ServedPage,
  serverGoneAt,
} from './page-servers.ts';

const PORT = 3000;
const at = (seconds: number) => new Date(Date.UTC(2027, 0, 1) + seconds * 1000);
const on = (ports: readonly number[]) => ports.map((port) => ({ port, process: null }));

/** What a machine says after a while. A full list leaves some out, and may or may not have the port. */
const report = fc
  .record({ seconds: fc.integer({ min: 1, max: 20 }), isThere: fc.boolean(), isFull: fc.boolean() })
  .map(({ isThere, isFull, ...rest }) => {
    const others = Array.from({ length: isFull ? MAX_LISTENING_PORTS - 1 : 1 }, (_, index) => 4000 + index);
    return { ...rest, isThere, isFull, listening: on([...others, isThere ? PORT : 5000]) };
  });
const reports = fc.array(report, { minLength: 1, maxLength: 25 });
type Report = typeof reports extends fc.Arbitrary<(infer One)[]> ? One : never;

/** Keeps a page as the services do: one report after the other. */
function follow(all: readonly Report[], followsServer: boolean) {
  let page: ServedPage = { port: PORT, followsServer, serverGoneAt: null };
  let seconds = 0;
  const seen = new Set<number>();
  const told = all.map((one) => {
    seconds += one.seconds;
    for (const { port } of one.listening) seen.add(port);
    const machine = { listening: one.listening, announcedPorts: [...seen] };
    page = { ...page, serverGoneAt: serverGoneAt(page, machine, at(seconds)) };
    return { ...one, page, machine, at: seconds };
  });
  return { told, page, now: seconds };
}

describe('a page, whatever its machine reports', () => {
  it('has lost its server since the first complete report without it after the last one with it', () => {
    fc.assert(
      fc.property(reports, fc.boolean(), (all, followsServer) => {
        const { told, page } = follow(all, followsServer);
        const last = told.findLastIndex(({ isThere }) => isThere);
        const first = told.slice(last + 1).find(({ isFull }) => !isFull);
        // Of a page that somebody opened by its number, nobody knows that there ever was a server.
        const isKnown = followsServer || last !== -1;
        expect(page.serverGoneAt).toEqual(first && isKnown ? at(first.at) : null);
      }),
    );
  });

  it('stays as it is when a report comes twice', () => {
    fc.assert(
      fc.property(reports, fc.boolean(), (all, followsServer) => {
        for (const { page, machine, at: seconds } of follow(all, followsServer).told) {
          expect(serverGoneAt(page, machine, at(seconds + 5))).toEqual(page.serverGoneAt);
        }
      }),
    );
  });

  it('is left alone as long as its server was there within the patience', () => {
    fc.assert(
      fc.property(reports, fc.boolean(), fc.boolean(), fc.nat(40), (all, followsServer, isPublic, later) => {
        const { told, page, now } = follow(all, followsServer);
        const there = told.findLast(({ isThere }) => isThere);
        fc.pre(there !== undefined && now + later - there.at < SERVER_GRACE_SECONDS);
        expect(afterServer({ ...page, isPublic }, at(now + later))).toBeNull();
      }),
    );
  });

  it('never says that nothing listens right after a report that names its port', () => {
    fc.assert(
      fc.property(reports, fc.boolean(), (all, followsServer) => {
        for (const { page, machine, isThere } of follow(all, followsServer).told) {
          const listens = pageListens(page, { ...machine, status: 'running', directory: '/work' });
          if (isThere) expect(listens).toBe(true);
          else expect(listens).not.toBe(true);
        }
      }),
    );
  });
});
