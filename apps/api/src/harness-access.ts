import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RemoteServer, ServerTool } from '@yoke/contracts';
import {
  appendAudit,
  getConnectorHarnessSignIn,
  getMembershipRole,
  type HarnessSignInKey,
  type StoredTool,
  type TenantScope,
  type Trx,
  updateConnectorHarnessSignIn,
  withTenant,
} from '@yoke/db';
import { can, signInStep, type UnwantedAccess, worksUntilEnd } from '@yoke/domain';
import { getHarnessAdapter, type ServerSignIns } from '@yoke/harness-adapters';
import { SecretUnavailableError } from '@yoke/secrets';
import type { ApiConfig } from './config.ts';
import type { ApiDependencies } from './dependencies.ts';
import { SignInService } from './sign-in-service.ts';

export type AccessDeps = Pick<ApiDependencies, 'db' | 'clock' | 'secrets'> & {
  config: Pick<ApiConfig, 'YOKE_SIGN_IN_URL' | 'YOKE_SIGN_IN_TOKEN'>;
};

/** What a machine gets of a sign-in. It cannot be renewed with it. */
export type HarnessAccess =
  | { state: 'ok'; version: number; credential: string; expiresAt: Date | null }
  | { state: 'signed_out' }
  /** The server does not renew it any more. */
  | { state: 'ended'; version: number }
  /** It may work in a while. */
  | { state: 'unavailable'; version: number; error: string };

/** A little more than the service takes. Then somebody else may try. */
const LEASE_MS = 60_000;
const LOOK_AGAIN_MS = 300;

export function serverSignInsOf(harness: HarnessSignInKey['harness']): ServerSignIns {
  const { serverSignIns } = getHarnessAdapter(harness);
  if (!serverSignIns) throw new Error(`the ${harness} harness cannot connect to a server itself`);
  return serverSignIns;
}

/**
 * The access of a person to a connector for a harness, good for a while (ADR 0053). Only here is a sign-in
 * renewed, by one process at a time, because servers take a second use of the same renewal for a theft and
 * end the sign-in. With `unwanted` the machine has an access that is of no more use. Opens its own
 * transactions, and none while the sign-in service works.
 */
export async function freshAccess(
  deps: AccessDeps,
  tenant: TenantScope,
  key: HarnessSignInKey,
  {
    server,
    unwanted,
    context = {},
  }: { server: RemoteServer; unwanted?: UnwantedAccess; context?: Record<string, string> },
): Promise<HarnessAccess> {
  const { db, clock, config, secrets } = deps;
  const signIns = serverSignInsOf(key.harness);
  const role = await getMembershipRole(db, { userId: key.userId, organizationId: tenant.organizationId });
  if (!role || !can(role, 'connector.use')) return { state: 'signed_out' };

  type Looked = { access: HarnessAccess } | 'wait' | { version: number; secretId: string; before: string };
  const look = (trx: Trx): Promise<Looked> => lookAt(trx).catch(unreadable);
  let seen = 0;
  const unreadable = (error: unknown): Looked => {
    if (!(error instanceof SecretUnavailableError)) throw error;
    return { access: { state: 'unavailable', version: seen, error: 'the stored sign-in cannot be read' } };
  };
  const lookAt = async (trx: Trx): Promise<Looked> => {
    const now = clock.now();
    const row = await getConnectorHarnessSignIn(trx, tenant, key, { lock: true });
    if (!row) return { access: { state: 'signed_out' } };
    const { version, secretId, expiresAt } = row;
    seen = version;
    const step = signInStep(row, { now, unwanted });
    if (step === 'ended') return { access: { state: 'ended', version } };
    if (step === 'wait') return 'wait';
    const use = { purpose: 'connector_sign_in', userId: key.userId };
    const about = { ...context, connectorId: key.connectorId, harness: key.harness };
    const before = await secrets.resolve(trx, tenant, secretId, { ...use, context: about });
    if (step === 'use') {
      return { access: { state: 'ok', version, credential: signIns.forMachine(before), expiresAt } };
    }
    const renewingUntil = new Date(now.getTime() + LEASE_MS);
    await updateConnectorHarnessSignIn(trx, tenant, { ...key, version }, { renewingUntil });
    return { version, secretId, before };
  };

  const deadline = performance.now() + LEASE_MS;
  for (;;) {
    const found = await withTenant(db, tenant, look);
    if (found === 'wait') {
      if (performance.now() > deadline) {
        return { state: 'unavailable', version: seen, error: 'its sign-in is still being renewed' };
      }
      await sleep(LOOK_AGAIN_MS);
      continue;
    }
    if ('access' in found) return found.access;
    const { version, secretId, before } = found;
    const at = { ...key, version };
    const renewal = await new SignInService(config).renewServer(key.harness, server, before);
    const done = await withTenant(db, tenant, async (trx): Promise<HarnessAccess | undefined> => {
      const now = clock.now();
      const row = await getConnectorHarnessSignIn(trx, tenant, key, { lock: true });
      // Somebody signed in again or ended it meanwhile, and that counts.
      if (row?.version !== version) return undefined;
      const audit = (outcome: 'ok' | 'failed', detail: object = {}) =>
        appendAudit(trx, tenant, {
          at: now,
          actorUserId: null,
          actorKind: 'system',
          action: 'connector.renew_sign_in',
          targetType: 'connector',
          targetId: key.connectorId,
          outcome,
          detail: { userId: key.userId, harness: key.harness, ...detail },
        });
      if ('credential' in renewal) {
        const { credential } = renewal;
        const expiresAt = signIns.expiresAt(credential);
        await secrets.rotate(trx, tenant, secretId, credential);
        await updateConnectorHarnessSignIn(trx, tenant, at, { renewedAt: now, expiresAt });
        await audit('ok');
        return { state: 'ok', version: version + 1, credential: signIns.forMachine(credential), expiresAt };
      }
      const { refused, message } = renewal;
      if (worksUntilEnd(row, { now, unwanted })) {
        await updateConnectorHarnessSignIn(trx, tenant, at, { renewingUntil: null });
        const { expiresAt } = row;
        return { state: 'ok', version, credential: signIns.forMachine(before), expiresAt };
      }
      await updateConnectorHarnessSignIn(
        trx,
        tenant,
        at,
        refused ? { endedAt: now } : { renewingUntil: null },
      );
      await audit('failed', { reason: refused ? 'refused' : 'unavailable' });
      return refused ? { state: 'ended', version } : { state: 'unavailable', version, error: message };
    });
    if (done) return done;
  }
}

/** Asks the harness's program which tools the server has. Throws an `ApiError`. */
export async function listServerTools(
  { config }: Pick<AccessDeps, 'config'>,
  harness: HarnessSignInKey['harness'],
  server: RemoteServer,
  credential: string | null,
): Promise<{ tools: StoredTool[]; hash: string }> {
  const tools = await new SignInService(config).serverTools(harness, server, credential);
  return describe(tools);
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** As the gateway describes them, without what the harness's program does not tell. */
function describe(listed: readonly ServerTool[]): { tools: StoredTool[]; hash: string } {
  const tools = listed
    .map(({ name, annotations }): StoredTool => {
      const sorted = Object.entries(annotations ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
      const definition = { name, ...(annotations && { annotations: Object.fromEntries(sorted) }) };
      return { name, hash: digest(definition), definition };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return { tools, hash: digest(tools.map(({ name, hash }) => [name, hash])) };
}
