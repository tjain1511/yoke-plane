import type { HarnessKind } from '@yoke/contracts';
import {
  type Connector,
  putConnectorHarnessSignIn,
  recordConnectorProblem,
  recordConnectorTools,
  removeConnectorHarnessSignIns,
  withTenant,
} from '@yoke/db';
import type { ResolvedSettings } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import type { ApiDependencies } from './dependencies.ts';
import { type AccessDeps, freshAccess, listServerTools, serverSignInsOf } from './harness-access.ts';
import { type HarnessConnector, offeredHarnesses } from './harness-connectors.ts';
import { ApiError } from './http/errors.ts';
import type { Action } from './http/tenant.ts';
import { refusedBy } from './settings.ts';

/** Refuses what the organization turned off or this installation cannot do. */
export function requireOffered(
  config: ApiDependencies['config'],
  settings: ResolvedSettings,
  harnesses: readonly HarnessKind[],
): void {
  const key = 'connector.allowHarness';
  if (!settings[key].value) {
    throw refusedBy(
      'not_allowed_by_policy',
      'connectors that the harness connects to are turned off here',
      key,
      settings[key],
    );
  }
  const offered = offeredHarnesses(config, settings);
  const missing = harnesses.find((harness) => !offered.includes(harness));
  if (missing === undefined) return;
  throw new ApiError(
    'connector_not_allowed',
    `the ${missing} harness cannot connect to a server by itself here`,
  );
}

/**
 * Keeps what the harness's program keeps of a sign-in, for all sessions of its person with the harness. It
 * takes the place of the one before. Hold the connector's lock.
 */
export async function storeHarnessSignIn(
  { secrets }: Pick<ApiDependencies, 'secrets'>,
  { trx, ctx, now }: Action,
  {
    connector,
    harness,
    credential,
    via,
  }: {
    connector: Pick<Connector, 'id' | 'name'>;
    harness: HarnessKind;
    credential: string;
    /** The sign-in service, or a machine where the person had signed in by hand. */
    via: 'sign_in' | 'machine';
  },
): Promise<void> {
  const secretId = await secrets.put(trx, ctx, {
    kind: 'connector.harness_sign_in',
    name: connector.name,
    value: credential,
    ownerUserId: ctx.userId,
  });
  const before = await putConnectorHarnessSignIn(trx, ctx, {
    ...{ connectorId: connector.id, userId: ctx.userId, harness },
    ...{ secretId, expiresAt: serverSignInsOf(harness).expiresAt(credential), now },
  });
  if (before !== undefined) await secrets.revoke(trx, ctx, before);
  const target = { type: 'connector' as const, id: connector.id };
  await appendUserAction(
    trx,
    { ...ctx, action: 'connector.harness_signed_in', target, detail: { harness, via } },
    now,
  );
}

/** Ends the caller's sign-in here. The provider is not told: only the vendor's own client may do that. */
export async function endHarnessSignIn(
  { secrets }: Pick<ApiDependencies, 'secrets'>,
  { trx, ctx, now }: Action,
  { connectorId, harness }: { connectorId: string; harness: HarnessKind },
): Promise<void> {
  const ended = await removeConnectorHarnessSignIns(trx, ctx, { connectorId, harness, userId: ctx.userId });
  if (ended.length === 0) return;
  for (const secretId of ended) await secrets.revoke(trx, ctx, secretId);
  const target = { type: 'connector' as const, id: connectorId };
  await appendUserAction(
    trx,
    { ...ctx, action: 'connector.harness_sign_out', target, detail: { harness } },
    now,
  );
}

/** Lists the tools of a connector with the program of a harness. Returns what went wrong, or null. */
export async function refreshHarnessTools(
  deps: AccessDeps,
  ctx: Action['ctx'],
  { id: connectorId, name, url, auth, harnesses }: HarnessConnector,
  wanted?: HarnessKind,
): Promise<string | null> {
  const server = { name, url };
  let problem = 'nobody is signed in to it';
  for (const harness of wanted ? [wanted] : harnesses) {
    const key = { connectorId, userId: ctx.userId, harness };
    const access = auth === 'none' ? undefined : await freshAccess(deps, ctx, key, { server });
    if (access?.state === 'signed_out') continue;
    if (access && access.state !== 'ok') {
      problem = access.state === 'ended' ? 'the sign-in has ended; sign in again' : access.error;
      continue;
    }
    try {
      const { tools, hash } = await listServerTools(deps, harness, server, access?.credential ?? null);
      const now = deps.clock.now();
      await withTenant(deps.db, ctx, (trx) =>
        recordConnectorTools(trx, ctx, { connectorId, tools, hash, now }),
      );
      return null;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      problem = error.message;
    }
  }
  await withTenant(deps.db, ctx, (trx) => recordConnectorProblem(trx, ctx, { connectorId, problem }));
  return problem;
}
