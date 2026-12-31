import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { TestApi } from './api.ts';

/** The tables behind the path parameters, by the names the routes give them. */
const PARAMETERS = {
  projectId: 'projects',
  profileId: 'provider_profiles',
  accountId: 'harness_accounts',
  signInId: 'harness_sign_ins',
  gitAccountId: 'git_accounts',
  connectorId: 'connectors',
  skillId: 'skills',
  pluginId: 'plugins',
  sourceId: 'secret_sources',
  bindingId: 'secret_bindings',
  sessionId: 'sessions',
  attachmentId: 'attachments',
  artifactId: 'artifacts',
  approvalId: 'approvals',
  grantId: 'access_grants',
  operationId: 'repository_operations',
  repositoryId: 'session_repositories',
  turnId: 'turns',
  activityId: 'session_activities',
  invitationId: 'invitations',
  tokenId: 'api_tokens',
  poolId: 'harness_account_pools',
  endpointId: 'webhook_endpoints',
  subscriptionId: 'event_subscriptions',
  deliveryId: 'event_deliveries',
} as const;
export type ResourceIds = Record<keyof typeof PARAMETERS | 'userId' | 'settingsEntryId', string>;

/** One resource of each kind that an organization has. Fails when there is none, except of `without`. */
export async function resourceIds(
  { db }: Pick<TestApi, 'db'>,
  organizationId: string,
  userId: string,
  { without = [] }: { without?: readonly string[] } = {},
): Promise<ResourceIds> {
  const first = async (table: string, column = 'id') => {
    const { rows } = await sql<{ id: string }>`
      select ${sql.ref(column)} as id from ${sql.table(table)}
      where organization_id = ${organizationId} order by id limit 1`.execute(db.owner);
    if (!rows[0] && !without.includes(table)) throw new Error(`no row in ${table}`);
    return rows[0]?.id ?? randomUUID();
  };
  const found = await Promise.all(
    Object.entries(PARAMETERS).map(async ([name, table]) => [name, await first(table)] as const),
  );
  return {
    ...(Object.fromEntries(found) as Record<keyof typeof PARAMETERS, string>),
    userId,
    settingsEntryId: await first('settings_changes', 'change_set_id'),
  };
}

/** The path of a route with these IDs in place of its parameters. */
export const pathOf = (route: string, ids: Record<string, string>): string =>
  route.replace(/:(\w+)/g, (_match, name: string) => {
    const value = ids[name];
    if (value === undefined) throw new Error(`${route}: say what ${name} is in resources.ts`);
    return value;
  });
