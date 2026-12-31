import type { MachineStatus, Role, SettingKey, SettingScope } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import {
  accessEnd,
  accessExpiry,
  accessRefusal,
  type AccessRequest,
  type GrantFacts,
  isTerminalReply,
} from './access.ts';
import { desktopOffer } from './desktop.ts';
import { coversPorts } from './ports.ts';
import { resolveSettings, SETTINGS, type SettingLayer, validateChange } from './settings.ts';

const layer = (scope: SettingScope, values: Partial<Record<SettingKey, unknown>>): SettingLayer => ({
  scope,
  entries: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value, locked: false }])),
});
const settings = (values: Partial<Record<SettingKey, unknown>> = {}) =>
  resolveSettings([layer('organization', values)]);

type Asked = Partial<Omit<AccessRequest, 'actor' | 'machine' | 'session'>> & {
  role?: Role;
  owner?: boolean;
  status?: MachineStatus;
  archived?: boolean;
  access?: AccessRequest['machine'];
};
const request = ({
  role = 'member',
  owner = true,
  status = 'running',
  archived = false,
  ...rest
}: Asked = {}) => ({
  actor: { userId: 'me', role },
  session: {
    ownerUserId: owner ? 'me' : 'somebody',
    projectId: 'p',
    status: archived ? ('archived' as const) : ('open' as const),
  },
  machine: { id: 'machine', status, access: ['terminal', 'port'] as const },
  settings: settings(),
  kind: 'terminal' as const,
  ...rest,
});

describe('whether somebody may open access', () => {
  it('is for the owner of a session whose machine runs', () => {
    expect(accessRefusal(request())).toBeNull();
    expect(accessRefusal(request({ role: 'viewer' }))).toBe('permission');
    expect(accessRefusal(request({ owner: false }))).toBe('not_owner');
    expect(accessRefusal(request({ archived: true }))).toBe('session_ended');
    for (const status of ['booting', 'pausing', 'paused', 'resuming', 'destroying'] as const) {
      expect(accessRefusal(request({ status })), status).toBe('machine_not_running');
    }
    expect(accessRefusal({ ...request(), machine: undefined })).toBe('machine_not_running');
    expect(accessRefusal({ ...request(), machine: { status: 'running', access: ['port'] } })).toBe(
      'not_supported',
    );
    expect(accessRefusal({ ...request(), machine: { status: 'running', access: null } })).toBe(
      'not_supported',
    );
  });

  it('is for admins in the sessions of others only when a setting says so', () => {
    const allowed = settings({ 'access.adminsMayOpen': true });
    expect(accessRefusal(request({ role: 'admin', owner: false }))).toBe('not_owner');
    expect(accessRefusal(request({ role: 'admin', owner: false, settings: allowed }))).toBeNull();
    expect(accessRefusal(request({ role: 'member', owner: false, settings: allowed }))).toBe('not_owner');
  });

  it('is never for a token without the scope, and no token can have it', () => {
    const actor = { userId: 'me', role: 'owner' as const, scopes: new Set(['session.control' as never]) };
    expect(accessRefusal({ ...request(), actor })).toBe('permission');
  });

  it('follows the settings', () => {
    expect(accessRefusal(request({ settings: settings({ 'access.terminalEnabled': false }) }))).toBe(
      'disabled',
    );
    expect(
      accessRefusal(request({ kind: 'port', settings: settings({ 'access.portForwardingEnabled': false }) })),
    ).toBe('disabled');
    const ports = settings({ 'access.allowedPorts': ['3000', '8000-8999'] });
    const ask = (port: number) => accessRefusal(request({ kind: 'port', port, settings: ports }));
    expect([3000, 8000, 8999].map(ask)).toEqual([null, null, null]);
    expect([2999, 3001, 7999, 9000].map(ask)).toEqual(Array(4).fill('port_not_allowed'));
    // A page is connections to a port, so it has the same limits.
    const page = (rest: Asked) => accessRefusal(request({ kind: 'page', port: 9000, ...rest }));
    expect(page({ settings: ports })).toBe('port_not_allowed');
    expect(page({ settings: settings({ 'access.portForwardingEnabled': false }) })).toBe('disabled');
    expect(page({ access: { status: 'running', access: ['port'] } })).toBeNull();
  });
});

describe('SSH without one-time names', () => {
  const off = settings({ 'access.sshNamesEnabled': false });
  const machine = { id: 'machine', status: 'running' as const, access: ['exec'] as const };
  const ssh = (byName: boolean) => ({ ...request({ kind: 'ssh', settings: off, byName }), machine });

  it('refuses names and leaves keys alone', () => {
    expect(accessRefusal({ ...ssh(true), settings: settings() })).toBeNull();
    expect(accessRefusal(ssh(true))).toBe('names_off');
    expect(accessRefusal(ssh(false))).toBeNull();
  });

  it('ends what was opened with a name', () => {
    const now = new Date();
    const grant = { expiresAt: new Date(now.getTime() + 1_000), endReason: null, machineId: 'machine' };
    expect(accessEnd({ now, grant, signedIn: true, request: ssh(true) })).toBe('disabled');
    expect(accessEnd({ now, grant, signedIn: true, request: ssh(false) })).toBeNull();
  });

  it('cannot be allowed again below a scope that turned them off', () => {
    const layers = [layer('platform', { 'access.sshNamesEnabled': false })];
    const change = { key: 'access.sshNamesEnabled', scope: 'organization', value: true } as const;
    expect(validateChange(SETTINGS, layers, change).ok).toBe(false);
  });
});

describe('whether somebody may open a desktop', () => {
  const machine = { id: 'machine', status: 'running' as const, access: ['desktop'] as const };
  const desktop = (asked: Asked = {}) => request({ kind: 'desktop', access: undefined, ...asked });
  const ask = (asked: Asked = {}) => accessRefusal({ ...desktop(asked), machine });

  it('is for the owner, and needs a machine that has one', () => {
    expect(ask()).toBeNull();
    expect(ask({ viewOnly: true })).toBeNull();
    expect(accessRefusal(desktop())).toBe('not_supported');
    expect(ask({ settings: settings({ 'access.desktopEnabled': false }) })).toBe('disabled');
  });

  it('is for others only to watch, and only when a setting says so', () => {
    const watching = settings({ 'access.desktopWatching': true });
    expect(ask({ owner: false, viewOnly: true, role: 'admin' })).toBe('not_owner');
    expect(ask({ owner: false, viewOnly: true, role: 'admin', settings: watching })).toBeNull();
    expect(ask({ owner: false, role: 'admin', settings: watching })).toBe('not_owner');
    expect(ask({ kind: 'terminal', owner: false, role: 'admin', settings: watching })).toBe('not_owner');
  });

  it('is offered as what the person may do with it', () => {
    const offer = (asked: Asked = {}) => desktopOffer({ ...desktop(asked), machine });
    expect(offer()).toEqual({ available: true, refusal: null, mayDrive: true, watchFirst: false });
    const control = (value: string) => ({ settings: settings({ 'access.desktopControl': value }) });
    expect(offer(control('watch_first'))).toMatchObject({ mayDrive: true, watchFirst: true });
    expect(offer(control('watch_only'))).toMatchObject({ available: true, mayDrive: false });
    expect(offer({ owner: false })).toMatchObject({ available: false, refusal: 'not_owner' });
  });

  it('ends one that was opened with the clipboard once that is off', () => {
    const now = new Date(0);
    const end = (clipboard: boolean) =>
      accessEnd({
        now,
        grant: { expiresAt: new Date(1), endReason: null, machineId: 'machine', clipboard },
        signedIn: true,
        request: { ...desktop({ settings: settings({ 'access.desktopClipboard': false }) }), machine },
      });
    expect(end(true)).toBe('disabled');
    expect(end(false)).toBeNull();
  });
});

describe('whether open access may go on', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  const facts = (change: Partial<GrantFacts> = {}): GrantFacts => ({
    now,
    grant: { expiresAt: new Date(now.getTime() + 1), endReason: null, machineId: 'machine' },
    signedIn: true,
    request: request(),
    ...change,
  });

  it('ends for the reason that applies', () => {
    expect(accessEnd(facts())).toBeNull();
    const grant = facts().grant;
    expect(accessEnd(facts({ grant: { ...grant, endReason: 'ended_by_admin' } }))).toBe('ended_by_admin');
    expect(accessEnd(facts({ grant: { ...grant, expiresAt: now } }))).toBe('expired');
    expect(accessEnd(facts({ grant: { ...grant, machineId: 'an older one' } }))).toBe('machine_stopped');
    expect(accessEnd(facts({ signedIn: false }))).toBe('signed_out');
    expect(accessEnd(facts({ request: undefined }))).toBe('permission_lost');
    const cases: [Asked, string][] = [
      [{ role: 'viewer' }, 'permission_lost'],
      [{ owner: false }, 'permission_lost'],
      [{ owner: false, role: 'admin' }, 'disabled'],
      [{ settings: settings({ 'access.terminalEnabled': false }) }, 'disabled'],
      [{ archived: true }, 'session_ended'],
      [{ status: 'pausing' }, 'machine_paused'],
      [{ status: 'paused' }, 'machine_paused'],
      [{ status: 'destroying' }, 'machine_stopped'],
      [{ status: 'failed' }, 'machine_stopped'],
    ];
    for (const [change, reason] of cases) {
      expect(accessEnd(facts({ request: request(change) })), JSON.stringify(change)).toBe(reason);
    }
  });

  it('never outlasts the machine', () => {
    const at = (seconds: number) => new Date(now.getTime() + seconds * 1000);
    expect(accessExpiry(now, 60, at(100))).toEqual(at(60));
    expect(accessExpiry(now, 60, at(10))).toEqual(at(10));
  });
});

describe('ports', () => {
  it('compares whole ranges', () => {
    expect(coversPorts(['3000', '8000-8999'], '8100-8200')).toBe(true);
    expect(coversPorts(['3000', '8000-8999'], '8900-9000')).toBe(false);
    expect(coversPorts([], '80')).toBe(false);
  });

  it('lets a lower scope only narrow the list', () => {
    const layers = [layer('organization', { 'access.allowedPorts': ['3000-3999'] })];
    const change = (value: string[]) =>
      validateChange(SETTINGS, layers, { key: 'access.allowedPorts', scope: 'project', value });
    expect(change(['3000', '3100-3200']).ok).toBe(true);
    expect(change(['2999-3100']).ok).toBe(false);
    expect(change(['nonsense']).ok).toBe(false);
    const both = [...layers, layer('project', { 'access.allowedPorts': ['3100-3200', '22'] })];
    expect(resolveSettings(both)['access.allowedPorts'].value).toEqual(['3100-3200']);
  });

  it('lets an organization turn on what is off by default, but not what the platform turned off', () => {
    const admins = 'access.adminsMayOpen';
    expect(validateChange(SETTINGS, [], { key: admins, scope: 'organization', value: true }).ok).toBe(true);
    const terminal = 'access.terminalEnabled';
    const off = [layer('platform', { [terminal]: false })];
    expect(validateChange(SETTINGS, off, { key: terminal, scope: 'organization', value: true }).ok).toBe(
      false,
    );
  });
});

describe('what counts as typing', () => {
  it('is not what a terminal answers by itself', () => {
    for (const reply of [
      '\x1b[5;12R',
      '\x1b[?62;22c',
      '\x1b[>0;276;0c',
      '\x1b[0n',
      '\x1b[I',
      '\x1b[O',
      '\x1b]11;rgb:ffff/ffff/ffff\x07',
      '\x1b[I\x1b[1;1R',
    ]) {
      expect(isTerminalReply(reply), JSON.stringify(reply)).toBe(true);
    }
    for (const typed of ['a', '\r', '\x03', '\x1b[A', '\x1b', '\x1b[200~text\x1b[201~', 'x\x1b[1;1R', '']) {
      expect(isTerminalReply(typed), JSON.stringify(typed)).toBe(false);
    }
  });
});
