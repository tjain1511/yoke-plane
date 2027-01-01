import { createAccessGrant, type StoredGrant, type TenantContext, withTenant } from '@yoke/db';
import { ApiError } from '../http/errors.ts';
import type { TenantCall } from '../http/tenant.ts';
import { type AccessHub, endShared, type HubDeps } from './hub.ts';
import { MachineConnectionError, type ProcessEnd } from './machine-connection.ts';
import { allowAccess, auditOpened } from './open.ts';

const COMMAND_MS = 20_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

/**
 * Lets the platform run commands on the machine of a session for a person, who may open a terminal there
 * and do the same by hand. Nobody gets the ticket of the grant. End it with `endCommands`.
 */
export async function openForCommands(
  call: TenantCall,
  config: HubDeps['config'],
  { sessionId, webSessionId }: { sessionId: string; webSessionId: string },
): Promise<StoredGrant> {
  const wanted = { kind: 'terminal', port: null } as const;
  const { session, machine, expiresAt } = await allowAccess(call, config, sessionId, wanted);
  if (!machine.access?.includes('exec')) {
    throw new ApiError('conflict', 'the machine of this session is too old for this', {
      details: { reason: 'not_supported' },
    });
  }
  const { trx, ctx, now } = call;
  const grant = { sessionId, machine, webSessionId, ...wanted, expiresAt, ticketExpiresAt: now, now };
  const opened = await createAccessGrant(trx, ctx, grant);
  await auditOpened(call, session, opened.grant);
  return opened.grant;
}

/** What it prints. That never goes into a log, an event or an error. */
export async function runCommand(
  hub: AccessHub,
  ctx: TenantContext,
  grant: StoredGrant,
  command: string,
): Promise<string> {
  const connection = await hub.connectCommand(ctx, grant, command);
  const timer = setTimeout(
    () => connection.destroy(new MachineConnectionError('machine_unreachable')),
    COMMAND_MS,
  );
  let end: ProcessEnd | undefined;
  connection.once('exit', (ended: ProcessEnd) => {
    end = ended;
  });
  connection.stderr.resume();
  connection.end();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of connection as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) throw new MachineConnectionError('closed');
      chunks.push(chunk);
    }
  } catch (error) {
    if (!(error instanceof MachineConnectionError)) throw error;
    throw new ApiError('conflict', 'the machine of this session did not answer; try again', {
      details: { reason: error.reason },
    });
  } finally {
    clearTimeout(timer);
    connection.destroy();
  }
  if (end?.code !== 0) {
    throw new ApiError('conflict', 'the machine of this session could not look for sign-ins', {
      details: { reason: 'failed' },
    });
  }
  return Buffer.concat(chunks).toString();
}

export async function endCommands(
  { db, clock }: Pick<HubDeps, 'db' | 'clock'>,
  ctx: TenantContext,
  { id: grantId }: StoredGrant,
): Promise<void> {
  await withTenant(db, ctx, (trx) => endShared(trx, ctx, { grantId, reason: 'closed', now: clock.now() }));
}
