import type { AwsSignInStatus } from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Database } from '../schema.ts';
import { notifyRightsChange } from './rights-changes.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId } from '../values.ts';

/** The login of one connection at AWS IAM Identity Center. */
export interface AwsSignIn {
  /** Another one for every attempt. */
  id: string;
  sourceId: string;
  userId: string;
  status: AwsSignInStatus;
  secretId: string;
  userCode: string | null;
  verificationUri: string | null;
  /** Of the code while pending, then of the access token. */
  expiresAt: Date;
  pollSeconds: number;
  problem: string | null;
  signedInAt: Date | null;
  /** When somebody has to sign in again. Null when AWS does not say. */
  endsAt: Date | null;
}

const toSignIn = (row: Selectable<Database['aws_sign_ins']>): AwsSignIn => ({
  id: row.id,
  sourceId: row.source_id,
  userId: row.user_id,
  status: row.status,
  secretId: row.secret_id,
  userCode: row.user_code,
  verificationUri: row.verification_uri,
  expiresAt: row.expires_at,
  pollSeconds: row.poll_seconds,
  problem: row.problem,
  signedInAt: row.signed_in_at,
  endsAt: row.ends_at,
});

export async function listAwsSignIns(
  trx: Trx,
  tenant: TenantScope,
  { sourceId }: { sourceId?: string } = {},
): Promise<AwsSignIn[]> {
  const rows = await trx
    .selectFrom('aws_sign_ins')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .$if(sourceId !== undefined, (query) => query.where('source_id', '=', sourceId ?? ''))
    .execute();
  return rows.map(toSignIn);
}

/** For the caller. Remove the one before in the same transaction. */
export async function createAwsSignIn(
  trx: Trx,
  ctx: TenantContext,
  input: Pick<AwsSignIn, 'sourceId' | 'secretId' | 'expiresAt' | 'pollSeconds'> & {
    userCode: string;
    verificationUri: string;
    now: Date;
  },
): Promise<void> {
  await trx
    .insertInto('aws_sign_ins')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      source_id: input.sourceId,
      user_id: ctx.userId,
      status: 'pending',
      secret_id: input.secretId,
      user_code: input.userCode,
      verification_uri: input.verificationUri,
      expires_at: input.expiresAt,
      poll_seconds: input.pollSeconds,
      next_ask_at: new Date(input.now.getTime() + input.pollSeconds * 1000),
      created_at: input.now,
    })
    .execute();
}

/**
 * Lets the caller alone ask AWS about it until `until`. Undefined when somebody else does, when it is too
 * early, or when it is not as the caller read it any more.
 */
export async function claimAwsSignIn(
  trx: Trx,
  tenant: TenantScope,
  { id, status, expiresAt }: Pick<AwsSignIn, 'id' | 'status' | 'expiresAt'>,
  { now, until }: { now: Date; until: Date },
): Promise<AwsSignIn | undefined> {
  const row = await trx
    .updateTable('aws_sign_ins')
    .set({ next_ask_at: until })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('status', '=', status)
    // Another one than before when somebody has just renewed it.
    .where('expires_at', '=', expiresAt)
    .where('next_ask_at', '<=', now)
    .returningAll()
    .executeTakeFirst();
  return row && toSignIn(row);
}

/** False when it was removed, replaced or changed since: it has to have the status `from`. */
export async function updateAwsSignIn(
  trx: Trx,
  tenant: TenantScope,
  { id, from }: { id: string; from: AwsSignInStatus },
  change: {
    status: AwsSignInStatus;
    pollSeconds?: number;
    problem?: string | null;
    expiresAt?: Date;
    signedInAt?: Date;
    endsAt?: Date | null;
    nextAskAt: Date;
  },
): Promise<boolean> {
  await notifyRightsChange(trx, tenant);
  const row = await trx
    .updateTable('aws_sign_ins')
    .set({
      status: change.status,
      next_ask_at: change.nextAskAt,
      problem: change.problem ?? null,
      ...(change.pollSeconds !== undefined && { poll_seconds: change.pollSeconds }),
      ...(change.expiresAt && { expires_at: change.expiresAt }),
      ...(change.signedInAt && { signed_in_at: change.signedInAt }),
      ...(change.endsAt !== undefined && { ends_at: change.endsAt }),
      ...(change.status !== 'pending' && { user_code: null, verification_uri: null }),
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('status', '=', from)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** Of one connection, or of one person. Returns the secrets to revoke. */
export async function removeAwsSignIns(
  trx: Trx,
  tenant: TenantScope,
  of: { sourceId: string } | { userId: string },
): Promise<string[]> {
  await notifyRightsChange(trx, tenant);
  const [column, value] = 'sourceId' in of ? ['source_id', of.sourceId] : ['user_id', of.userId];
  const { rows } = await sql<{ secret_id: string }>`delete from aws_sign_ins
    where organization_id = ${tenant.organizationId} and ${sql.ref(column)} = ${value}
    returning secret_id`.execute(trx);
  return rows.map(({ secret_id }) => secret_id);
}
