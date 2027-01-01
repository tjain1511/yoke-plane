import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database, JsonObject } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { hashToken, newToken } from '../tokens.ts';
import { toJson } from '../values.ts';

export interface ConnectorOAuthClient {
  /** Whether an admin entered it or the platform registered itself. */
  source: 'entered' | 'registered';
  clientId: string;
  /** Null for a public client. */
  secretId: string | null;
  /** How the secret is sent. Null: what the server prefers. */
  authMethod: string | null;
  secretExpiresAt: Date | null;
  /** For a connector of a harness. Null: any free port. */
  callbackPort: number | null;
}

/** How the platform signs people in to one connector. */
export interface ConnectorOAuth {
  scopes: string[];
  /** As packages/oauth describes it. Null before the first sign-in. */
  server: JsonObject | null;
  resource: string | null;
  client: ConnectorOAuthClient | null;
}

const toConnectorOAuth = (row: Selectable<Database['connector_oauth']>): ConnectorOAuth => ({
  scopes: row.scopes,
  server: row.server,
  resource: row.resource,
  client:
    row.client_id === null || row.client_source === null
      ? null
      : {
          source: row.client_source,
          clientId: row.client_id,
          secretId: row.client_secret_id,
          authMethod: row.client_auth_method,
          secretExpiresAt: row.client_secret_expires_at,
          callbackPort: row.client_callback_port,
        },
});

export async function getConnectorOAuth(
  trx: Trx,
  tenant: TenantScope,
  connectorId: string,
): Promise<ConnectorOAuth | undefined> {
  const row = await trx
    .selectFrom('connector_oauth')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .executeTakeFirst();
  return row && toConnectorOAuth(row);
}

/** Replaces everything. Hold the connector's lock, and revoke a client secret that this drops. */
export async function putConnectorOAuth(
  trx: Trx,
  ctx: TenantContext,
  { connectorId, value, now }: { connectorId: string; value: ConnectorOAuth; now: Date },
): Promise<void> {
  const change = {
    scopes: toJson(value.scopes),
    server: value.server && toJson(value.server),
    resource: value.resource,
    client_source: value.client?.source ?? null,
    client_id: value.client?.clientId ?? null,
    client_secret_id: value.client?.secretId ?? null,
    client_auth_method: value.client?.authMethod ?? null,
    client_secret_expires_at: value.client?.secretExpiresAt ?? null,
    client_callback_port: value.client?.callbackPort ?? null,
    updated_by: ctx.userId,
    updated_at: now,
  };
  await trx
    .insertInto('connector_oauth')
    .values({ connector_id: connectorId, organization_id: ctx.organizationId, ...change })
    .onConflict((conflict) => conflict.column('connector_id').doUpdateSet(change))
    .execute();
}

/**
 * Forgets a client that the platform registered and the server no longer knows, so that the next
 * sign-in registers again. Returns the secret to revoke in the same transaction.
 */
export async function forgetRegisteredClient(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, clientId }: { connectorId: string; clientId: string },
): Promise<string | null> {
  const row = await trx
    .selectFrom('connector_oauth')
    .select('client_secret_id')
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .where('client_source', '=', 'registered')
    .where('client_id', '=', clientId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!row) return null;
  await trx
    .updateTable('connector_oauth')
    .set({
      client_source: null,
      client_id: null,
      client_secret_id: null,
      client_auth_method: null,
      client_secret_expires_at: null,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .execute();
  return row.client_secret_id;
}

// ---------------------------------------------------------------- Sign-ins that were started

export interface ConnectorSignIn extends TenantScope {
  connectorId: string;
  userId: string;
  /** Whether it is for the whole organization. */
  shared: boolean;
  issuer: string;
  clientId: string;
  expiresAt: Date;
}

/** Remembers a sign-in and returns its state, which only its hash is kept of. */
export async function createConnectorSignIn(
  trx: Trx,
  ctx: TenantContext,
  input: Omit<ConnectorSignIn, 'organizationId' | 'userId'> & { now: Date },
): Promise<string> {
  await trx
    .deleteFrom('connector_oauth_states')
    .where('organization_id', '=', ctx.organizationId)
    .where('expires_at', '<=', input.now)
    .execute();
  const state = newToken();
  await trx
    .insertInto('connector_oauth_states')
    .values({
      state_hash: hashToken(state),
      organization_id: ctx.organizationId,
      connector_id: input.connectorId,
      user_id: ctx.userId,
      shared: input.shared,
      issuer: input.issuer,
      client_id: input.clientId,
      expires_at: input.expiresAt,
    })
    .execute();
  return state;
}

/** Cross-tenant: uses the state up and returns what it stands for, also when it has expired. */
export async function claimConnectorSignIn(db: Db, state: string): Promise<ConnectorSignIn | undefined> {
  const { rows } = await sql<ConnectorSignIn>`
    select organization_id as "organizationId", connector_id as "connectorId", user_id as "userId",
      shared, issuer, client_id as "clientId", expires_at as "expiresAt"
    from claim_connector_oauth_state(${hashToken(state)})`.execute(db);
  return rows[0];
}

// ---------------------------------------------------------------- Grants

/** A sign-in that is stored as a credential, with what is needed to end it at the server. */
export interface ConnectorGrantRef {
  credentialId: string;
  connectorId: string;
  secretId: string;
}

/** The active sign-ins to one connector, or of one user to every connector. */
export async function listConnectorGrants(
  trx: Trx,
  tenant: TenantScope,
  which: { connectorId: string } | { userId: string },
): Promise<ConnectorGrantRef[]> {
  return trx
    .selectFrom('connector_credentials as c')
    .innerJoin('connectors as k', 'k.id', 'c.connector_id')
    .select(['c.id as credentialId', 'c.connector_id as connectorId', 'c.secret_id as secretId'])
    .where('c.organization_id', '=', tenant.organizationId)
    .where('k.auth', '=', 'oauth')
    .where('c.revoked_at', 'is', null)
    .where((eb) =>
      'connectorId' in which
        ? eb('c.connector_id', '=', which.connectorId)
        : eb('c.user_id', '=', which.userId),
    )
    .execute();
}

/**
 * Holds one sign-in until the transaction ends, so that only one process renews it at a time. The
 * version tells whether somebody else did meanwhile. Undefined when it was removed.
 */
export async function lockConnectorGrant(
  trx: Trx,
  tenant: TenantScope,
  credentialId: string,
): Promise<{ secretId: string; version: number; signInRequired: boolean } | undefined> {
  const row = await trx
    .selectFrom('connector_credentials')
    .select(['secret_id', 'sign_in_required_at'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', credentialId)
    .where('revoked_at', 'is', null)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!row) return undefined;
  // Read after the lock was granted, or it would be the version from before the wait.
  const secret = await trx
    .selectFrom('secrets')
    .select('version')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', row.secret_id)
    .executeTakeFirstOrThrow();
  return {
    secretId: row.secret_id,
    version: secret.version,
    signInRequired: row.sign_in_required_at !== null,
  };
}

/** `at` null says that the sign-in works. */
export async function markSignInRequired(
  trx: Trx,
  tenant: TenantScope,
  { credentialId, at }: { credentialId: string; at: Date | null },
): Promise<void> {
  await trx
    .updateTable('connector_credentials')
    .set({ sign_in_required_at: at })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', credentialId)
    .where('revoked_at', 'is', null)
    .execute();
}
