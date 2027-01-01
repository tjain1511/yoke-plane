import { createHash } from 'node:crypto';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  type Connector,
  getConnector,
  listSessionConnectors,
  recordConnectorProblem,
  recordConnectorTools,
  type StoredTool,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { isExpired, parseGrant } from '@yoke/oauth';
import { SecretUnavailableError } from '@yoke/secrets';
import { type Caller, type CredentialRef, decideTools, type ExposedTool, findCredential } from './access.ts';
import type { Gateway } from './dependencies.ts';
import { type ExpiredGrant, refusedGrant, type RenewalDeps, renewGrant } from './renewal.ts';
import { UpstreamError } from './upstream/errors.ts';
import type { UpstreamTarget } from './upstream/pool.ts';

/** JSON with sorted keys, so that the order a server sends them in does not matter. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
const hash = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');

/** The parts of a tool that the agent is told, in a stable order. */
export function describeTools(tools: Tool[]): { tools: StoredTool[]; hash: string } {
  const described = tools
    .map(({ name, title, description, inputSchema, outputSchema, annotations }): StoredTool => {
      const definition = {
        name,
        ...(title !== undefined && { title }),
        ...(description !== undefined && { description }),
        inputSchema,
        ...(outputSchema && { outputSchema }),
        ...(annotations && { annotations }),
      };
      return { name, hash: hash(definition), definition };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return { tools: described, hash: hash(described.map((tool) => [tool.name, tool.hash])) };
}

/**
 * Resolves the secret for one use. A refusal is returned, not thrown, so that the caller commits and
 * it stays in the audit log.
 */
export async function resolveTarget(
  { secrets, clock }: Pick<Gateway, 'secrets' | 'clock'>,
  trx: Trx,
  tenant: TenantScope,
  input: {
    connector: Connector;
    userId: string;
    credential: CredentialRef | null;
    purpose: 'connector_call' | 'connector_discovery';
    context: Record<string, string>;
    /** Whether the token was renewed just now, so that another renewal would not help. */
    renewed: boolean;
  },
): Promise<UpstreamTarget | SecretUnavailableError | { renew: ExpiredGrant }> {
  const { connector, userId, credential, purpose } = input;
  if (!credential) return { connector, userId, credential: null };
  try {
    const context = { ...input.context, connectorId: connector.id };
    const value = await secrets.resolve(trx, tenant, credential.secretId, { purpose, userId, context });
    if (connector.auth !== 'oauth') return { connector, userId, credential: { ...credential, value } };
    const grant = parseGrant(value);
    if (!grant) return new SecretUnavailableError('unreadable');
    if (isExpired(grant, clock.now()) && !input.renewed) {
      return { renew: { connectorId: connector.id, userId, credential } };
    }
    return { connector, userId, credential: { ...credential, value: grant.accessToken } };
  } catch (error) {
    if (error instanceof SecretUnavailableError) return error;
    throw error;
  }
}

/** Asks a connector for its tools as one user and stores the answer, or why there was none. */
export async function discoverTools(
  gateway: Pick<Gateway, 'db' | 'clock' | 'pool' | 'log'> & RenewalDeps,
  { userId, connectorId, ...tenant }: TenantScope & { connectorId: string; userId: string },
): Promise<void> {
  const { db, clock, pool, log } = gateway;
  const about = { connectorId, userId };
  try {
    const target = await discoveryTarget(gateway, tenant, about, false);
    if (!target) return;
    const renewAndList = async (expired: ExpiredGrant): Promise<Tool[] | undefined> => {
      const { problem } = await renewGrant(gateway, tenant, expired);
      if (problem !== undefined) throw new UpstreamError(problem);
      const next = await discoveryTarget(gateway, tenant, about, true);
      return next && !('renew' in next) ? pool.listTools(next) : undefined;
    };
    const tools = await ('renew' in target
      ? renewAndList(target.renew)
      : pool.listTools(target).catch((error: unknown) => {
          const expired = refusedGrant(target, error);
          if (!expired) throw error;
          return renewAndList(expired);
        }));
    if (!tools) return;
    const described = describeTools(tools);
    await withTenant(db, tenant, (trx) =>
      recordConnectorTools(trx, tenant, { connectorId, ...described, now: clock.now() }),
    );
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    const problem = error.message;
    log.info({ connectorId, problem }, 'could not list the tools of a connector');
    await withTenant(db, tenant, (trx) => recordConnectorProblem(trx, tenant, { connectorId, problem }));
  }
}

/** What to ask for tools, or undefined when it is gone. Throws an `UpstreamError` that says why not. */
async function discoveryTarget(
  gateway: Pick<Gateway, 'db' | 'clock' | 'secrets' | 'config'>,
  tenant: TenantScope,
  { connectorId, userId }: { connectorId: string; userId: string },
  renewed: boolean,
): Promise<UpstreamTarget | { renew: ExpiredGrant } | undefined> {
  const found = await withTenant(gateway.db, tenant, async (trx) => {
    const connector = await getConnector(trx, tenant, connectorId);
    if (!connector || (connector.ownerUserId !== null && connector.ownerUserId !== userId)) return undefined;
    if (connector.transport === 'stdio' && !gateway.config.YOKE_ALLOW_STDIO_CONNECTORS) {
      return 'connectors that run a command are turned off in this installation';
    }
    const credential = await findCredential(trx, tenant, connector, userId);
    if (credential && 'code' in credential) {
      return credential.code === 'sign_in_required'
        ? credential.reason
        : 'a credential has to be added first';
    }
    const purpose = 'connector_discovery';
    return resolveTarget(gateway, trx, tenant, {
      connector,
      userId,
      credential,
      purpose,
      context: {},
      renewed,
    });
  });
  if (typeof found === 'string') throw new UpstreamError(found);
  if (found instanceof SecretUnavailableError)
    throw new UpstreamError('the stored credential cannot be read');
  return found;
}

/**
 * The tools the caller's agent is told about: those of the session's connectors that the policy does
 * not deny. Connectors that never answered are asked now, all at once, and one that fails is left out.
 */
export async function listCallerTools(gateway: Gateway, caller: Caller): Promise<ExposedTool[]> {
  const { db, config, log } = gateway;
  const usable = ({ disabledAt, harnesses, transport }: Connector) =>
    disabledAt === null &&
    harnesses === null &&
    (transport !== 'stdio' || config.YOKE_ALLOW_STDIO_CONNECTORS);
  const load = () =>
    withTenant(db, caller, (trx) => listSessionConnectors(trx, caller, caller.sessionId)).then((all) =>
      all.filter(usable),
    );
  let connectors = await load();
  const unknown = connectors.filter(({ tools }) => tools === null);
  if (unknown.length > 0) {
    await Promise.all(
      unknown.map(({ id: connectorId }) =>
        discoverTools(gateway, {
          organizationId: caller.organizationId,
          connectorId,
          userId: caller.userId,
        }).catch((error: unknown) => {
          log.error({ err: error, connectorId }, 'a connector could not be asked for its tools');
        }),
      ),
    );
    connectors = await load();
  }
  return withTenant(db, caller, async (trx) => {
    const tools: ExposedTool[] = [];
    for (const connector of connectors) {
      const decided = await decideTools(trx, caller, connector, caller.userId);
      tools.push(...decided.filter(({ decision }) => decision.effect !== 'deny'));
    }
    return tools;
  });
}
