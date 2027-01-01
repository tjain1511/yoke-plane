import {
  type MachineServer,
  MACHINE_SERVERS_SINCE,
  type MachineServersView,
  PutRepositoryServers,
  RemoveMachineServer,
  type ServerUse,
} from '@yoke/contracts';
import {
  disableRepositoryServers,
  enableRepositoryServers,
  getCurrentMachine,
  listRepositoryServers,
  touchSession,
  updateMachine,
} from '@yoke/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { appendUserAction } from '../audit.ts';
import { ApiError, notFound } from '../http/errors.ts';
import {
  readableSession,
  runInTenant,
  sessionIdOf,
  stayMember,
  type TenantCall,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { askAboutServers, hasOwnServers, serversForTurn } from '../machine-servers.ts';
import { refusedBy } from '../settings.ts';
import { askMachine, settingsOf, waitForAnswer, type WorkspaceDeps } from '../workspace.ts';

/** MCP servers that the harness has in its own configuration on the machine (ADR 0053). */
export function registerMachineServerRoutes(app: FastifyInstance, deps: WorkspaceDeps): void {
  /** As the machine says when it runs, and as the last turn said otherwise. Does not keep it awake. */
  const look = async (
    request: FastifyRequest,
    reply: FastifyReply,
    check: (call: TenantCall) => Promise<unknown> = () => Promise.resolve(),
  ): Promise<MachineServersView> => {
    const { asked, task, use, stored, ...view } = await runInTenant(deps, request, reply, async (call) => {
      await check(call);
      const { trx, ctx } = call;
      const session = await readableSession(call, sessionIdOf(request));
      const settings = await settingsOf(trx, ctx, deps.config, session);
      const use = await serversForTurn(trx, ctx, settings, session);
      const machine = await getCurrentMachine(trx, ctx, session.id);
      const answers = machine?.status === 'running' && (machine.workspace ?? 0) >= MACHINE_SERVERS_SINCE;
      const task = use && ({ kind: 'servers', harness: session.harness, use } as const);
      return {
        ...{ supported: hasOwnServers(session), enabled: use !== undefined, use, task },
        stored: machine?.servers ?? [],
        asked: task && answers ? await askAboutServers(call, session, task) : undefined,
      };
    });
    if (!use) return { ...view, live: false, servers: [] };
    if (asked && task) {
      try {
        const { servers } = await waitForAnswer(deps, asked, task, AbortSignal.timeout(WAIT_MS));
        return { ...view, live: true, servers };
      } catch (error) {
        // A machine that is busy or just went away. What the last turn saw is better than nothing.
        if (!(error instanceof ApiError)) throw error;
      }
    }
    return { ...view, live: false, servers: stored.flatMap((server) => asAgreed(server, use)) };
  };

  app.get('/sessions/:sessionId/machine-servers', (request, reply) => look(request, reply));

  app.put('/sessions/:sessionId/repository-servers', async (request, reply) => {
    const { digests, enabled } = parse(PutRepositoryServers, request.body);
    const mayChange = async (call: TenantCall) => {
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(request), 'connector.use');
      const settings = await settingsOf(call.trx, call.ctx, deps.config, session);
      const choice = settings['harness.repositoryServers'];
      if (enabled && (!settings['harness.machineServers'].value || choice.value === 'ignore')) {
        const key = settings['harness.machineServers'].value
          ? 'harness.repositoryServers'
          : 'harness.machineServers';
        const message = 'MCP servers of repositories are turned off';
        throw refusedBy('not_allowed_by_policy', message, key, settings[key]);
      }
      return session;
    };
    // Only what is there can be agreed to, and under the name that it has.
    const { servers } = await look(request, reply, mayChange);
    const named = servers.filter(({ origin, digest }) => origin === 'repository' && digests.includes(digest));
    if (enabled && named.length < new Set(digests).size) throw notFound('MCP server of a repository');
    await runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      const { id: sessionId } = await mayChange(call);
      const before = await listRepositoryServers(trx, ctx, sessionId);
      const added = named.filter(({ digest }) => !before.includes(digest));
      if (enabled) await enableRepositoryServers(trx, ctx, { sessionId, servers: added, now });
      const names = enabled
        ? added.map(({ name }) => name)
        : await disableRepositoryServers(trx, ctx, { sessionId, digests });
      if (names.length === 0) return;
      const action = enabled ? 'session.repository_servers_enable' : 'session.repository_servers_disable';
      await appendUserAction(
        trx,
        {
          ...{ ...ctx, action, target: { type: 'session', id: sessionId } },
          detail: { names, ...(enabled && { digests: added.map(({ digest }) => digest) }) },
        },
        now,
      );
    });
    return reply.code(204).send();
  });

  app.post('/sessions/:sessionId/machine-servers/remove', async (request, reply) => {
    const server = parse(RemoveMachineServer, request.body);
    let sessionId = '';
    const task = { kind: 'remove_server', harness: 'claude-code', ...server } as const;
    await askMachine(deps, request, reply, task, async (call) => {
      const { trx, ctx, now } = call;
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(request), 'connector.use');
      sessionId = session.id;
      await touchSession(trx, ctx, session.id, now);
      await appendUserAction(
        trx,
        {
          ...{ ...ctx, action: 'session.machine_server_remove', target: { type: 'session', id: session.id } },
          detail: { ...server },
        },
        now,
      );
      return askAboutServers(call, session, { ...task, harness: session.harness });
    });
    await runInTenant(deps, request, reply, async ({ trx, ctx }) => {
      const machine = await getCurrentMachine(trx, ctx, sessionId);
      if (!machine?.servers) return;
      const isOther = (one: MachineServer) => one.name !== server.name || one.origin !== server.origin;
      await updateMachine(trx, ctx, machine.id, { servers: machine.servers.filter(isOther) });
    });
    return reply.code(204).send();
  });
}

/** A page that lists them does not wait longer for the machine. */
const WAIT_MS = 10_000;

/** Of the stored list, with what was agreed to or forbidden since. */
function asAgreed(server: MachineServer, { repository }: ServerUse): MachineServer[] {
  if (server.origin !== 'repository') return [server];
  if (repository === null) return [];
  const isUsed = repository === 'all' || repository.includes(server.digest);
  if (server.state === 'offered') return [isUsed ? { ...server, state: 'new' } : server];
  const wasUsed = !['shadowed', 'refused'].includes(server.state);
  return [wasUsed && !isUsed ? { ...server, state: 'offered', problem: null, tools: null } : server];
}
