import { describe, expect, it } from 'vitest';
import {
  AccessClientFrame,
  AccessGrant,
  AccessMachineCommand,
  AccessMachineFrame,
  AccessServerFrame,
  AccessStreamQuery,
  OpenAccess,
  PortRange,
} from './access.ts';
import { ControlFrame, RuntimeFrame } from './runtime.ts';

const GRANT = '0193f3a0-0000-7000-8000-000000000001';

describe('access', () => {
  it('asks for a port exactly when the kind is one', () => {
    expect(OpenAccess.safeParse({ kind: 'terminal' }).success).toBe(true);
    expect(OpenAccess.safeParse({ kind: 'port', port: 3000 }).success).toBe(true);
    for (const bad of [
      { kind: 'terminal', port: 22 },
      { kind: 'port' },
      { kind: 'port', port: 0 },
      { kind: 'port', port: 65_536 },
      { kind: 'port', port: 80, host: '10.0.0.1' },
    ]) {
      expect(OpenAccess.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('describes an SSH login without the name that opens it', () => {
    const ssh = { by: 'name', key: null, connections: 1 };
    const { ssh: login } = AccessGrant.pick({ ssh: true }).parse({ ssh: { ...ssh, username: 'y-secret' } });
    expect(login).toEqual(ssh);
    expect(AccessGrant.shape.ssh.safeParse({ ...ssh, connections: -1 }).success).toBe(false);
    expect(AccessGrant.shape.ssh.parse(null)).toBeNull();
  });

  it('reads ports and ranges', () => {
    for (const good of ['1', '3000', '8000-8999', '1-65535'])
      expect(PortRange.safeParse(good).success, good).toBe(true);
    for (const bad of ['', '0', '65536', '9-8', '80-', '-80', '080', '1-2-3', 'http', ' 80']) {
      expect(PortRange.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('limits what a browser may tell the machine', () => {
    expect(AccessClientFrame.safeParse({ type: 'resize', cols: 80, rows: 24 }).success).toBe(true);
    expect(AccessClientFrame.safeParse({ type: 'close' }).success).toBe(true);
    for (const cols of [0, 1_001, 1.5, '80']) {
      expect(AccessMachineCommand.safeParse({ type: 'resize', cols, rows: 24 }).success).toBe(false);
    }
    expect(AccessClientFrame.safeParse({ type: 'exec', command: 'id' }).success).toBe(false);
  });

  it('is opened with a ticket or gone on with, never both', () => {
    const [ticket, resume] = ['t'.repeat(43), 'r'.repeat(43)];
    expect(AccessStreamQuery.parse({ ticket })).toEqual({ ticket });
    expect(AccessStreamQuery.parse({ ticket, flow: '1' })).toEqual({ ticket, flow: '1' });
    expect(AccessStreamQuery.parse({ resume, from: '12' })).toEqual({ resume, from: 12 });
    for (const bad of [
      {},
      { ticket: 'short' },
      { resume },
      { resume, from: '-1' },
      { resume, from: '1e9' },
    ]) {
      expect(AccessStreamQuery.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('is understood between versions that know a window and those that do not', () => {
    const expiresAt = '2026-01-01T00:00:00.000Z';
    expect(AccessServerFrame.parse({ type: 'ready', expiresAt })).toEqual({ type: 'ready', expiresAt });
    expect(AccessMachineFrame.parse({ type: 'opened' })).toEqual({ type: 'opened' });
    // What a newer side adds is dropped, not refused.
    expect(AccessMachineFrame.parse({ type: 'opened', flow: true, more: 1 })).toEqual({
      type: 'opened',
      flow: true,
    });
    const open = {
      type: 'access.open',
      grantId: GRANT,
      kind: 'terminal',
      port: null,
      url: null,
      token: 't'.repeat(43),
      maxSeconds: 60,
    };
    expect(ControlFrame.parse(open)).toEqual(open);
    expect(ControlFrame.parse({ ...open, window: 1024 })).toEqual({ ...open, window: 1024 });
  });

  it('is asked for and refused over the control channel, and runtimes without it are understood', () => {
    const open = {
      type: 'access.open',
      grantId: GRANT,
      kind: 'port',
      port: 3000,
      url: null,
      token: 't'.repeat(43),
      maxSeconds: 60,
    };
    expect(ControlFrame.parse(open)).toEqual(open);
    expect(ControlFrame.safeParse({ ...open, token: 'short' }).success).toBe(false);
    expect(RuntimeFrame.safeParse({ type: 'access.failed', grantId: GRANT }).success).toBe(true);
    const hello = {
      type: 'hello',
      protocol: 1,
      token: 't'.repeat(43),
      runtimeVersion: '1',
      harnesses: ['fake'],
    };
    expect(RuntimeFrame.safeParse(hello).success).toBe(true);
    expect(RuntimeFrame.safeParse({ ...hello, access: ['terminal'] }).success).toBe(true);
    expect(RuntimeFrame.safeParse({ ...hello, access: ['ssh'] }).success).toBe(false);
  });
});
