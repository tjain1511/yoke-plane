import type { ConnectorDetail } from '@yoke/contracts';
import { createConnectorRefresh, setSessionConnectors, withTenant } from '@yoke/db';
import { createTestSession } from '@yoke/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestBrowser } from '../../../api/src/testing/api.ts';
import {
  call,
  gatewayUrlOf,
  openClient,
  type RunningTurn,
  startTestGateway,
  type TestGateway,
  toolNames,
} from '../testing/gateway.ts';
import { type MarkerServer, startMarker } from '../testing/marker.ts';

// Rollout gate 1, at the gateway: the address of a session's gateway opens that session's connectors,
// and nothing of another organization, not even when a grant points there.

const TOKENS = { acme: 'synthetic-acme-token', globex: 'synthetic-globex-token' };

let gateway: TestGateway;
let marker: MarkerServer;
let admin: TestBrowser;
let ours: ConnectorDetail;
let theirs: ConnectorDetail;
let running: RunningTurn;

beforeAll(async () => {
  marker = await startMarker({ serverId: 'srv', auth: true });
  await marker.setTokens({ [TOKENS.acme]: 'acme', [TOKENS.globex]: 'globex' });
  gateway = await startTestGateway();
  const { api } = gateway;
  await api.db.owner
    .updateTable('memberships')
    .set({ role: 'admin' })
    .where('organization_id', '=', api.globex.organizationId)
    .execute();
  // Belongs to both, so that only the organization tells the two apart, and never the person.
  admin = await api.browser('admin@example.test');
  const make = async (slug: 'acme' | 'globex', name: string) => {
    const base = `/api/v1/orgs/${slug}/connectors`;
    const { status, body } = await admin.post<ConnectorDetail>(base, {
      name,
      displayName: name,
      scope: 'organization',
      transport: 'http',
      url: marker.url,
      auth: 'bearer_token',
      policy: { defaultEffect: 'allow', allowReadOnly: false, locked: false },
    });
    expect(status).toBe(201);
    await admin.call('PUT', `${base}/${body.id}/credential`, { credential: TOKENS[slug] });
    return body;
  };
  ours = await make('acme', 'shared-name');
  await make('globex', 'shared-name');
  theirs = await make('globex', 'only-globex');
  running = await gateway.startTurn(admin, [ours.id]);
});
afterAll(async () => {
  running.runtime.drop();
  await gateway.close();
  await marker.stop();
});

describe('gate 1: tenant isolation at the gateway', () => {
  it("uses the connector and the credential of the session's organization, whatever others are called", async () => {
    const client = await openClient(running);
    expect((await toolNames(client)).every((name) => name.startsWith('shared-name__'))).toBe(true);
    expect(await call(client, 'shared-name__whoami_marker')).toBe('srv:acme:m');
    const before = await marker.calls();
    expect(await call(client, 'only-globex__whoami_marker')).toMatch(/^ERROR .*no access to the connector/);
    expect(await marker.calls()).toBe(before);
    await client.close();
  });

  it('cannot be given a connector of another organization, neither by the api nor by the database', async () => {
    const path = `/api/v1/orgs/acme/sessions/${running.session.id}/connectors`;
    const answer = await admin.call('PUT', path, { connectorIds: [ours.id, theirs.id] });
    expect(answer.status).toBe(404);
    const { api } = gateway;
    const grant = withTenant(api.db.app, api.acme, (trx) =>
      setSessionConnectors(trx, api.acme, {
        sessionId: running.session.id,
        connectors: [{ id: theirs.id, name: theirs.name }] as never,
        now: api.clock.now(),
      }),
    );
    await expect(grant).rejects.toThrow(/foreign key/);
  });

  it('does not take the token of one session for another', async () => {
    const { api } = gateway;
    const { sessionId: foreign } = await createTestSession(api.db.app, api.globex, api.clock.now());
    const ask = async (url: string) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      return response.status;
    };
    const url = gatewayUrlOf(running);
    expect(await ask(url)).toBe(200);
    expect(await ask(url.replace(running.session.id, foreign))).toBe(401);
  });

  it('lists the tools of a connector only for the organization that asked', async () => {
    const { api } = gateway;
    // The database refuses to record a request of acme for a connector of globex.
    const request = withTenant(api.db.app, api.acme, (trx) =>
      createConnectorRefresh(trx, api.acme, {
        connectorId: theirs.id,
        expiresAt: new Date(api.clock.now().getTime() + 60_000),
      }),
    );
    await expect(request).rejects.toThrow(/foreign key/);
  });
});
