import {
  type Activity,
  ActivityId,
  type ActivityOutput,
  ActivityOutputQuery,
  type BackgroundProcess,
  Id,
  type MachineProcess,
  ProcessId,
} from '@yoke/contracts';
import { getActivity, getTurn, listActivities, readActivityTexts, touchSession, withTenant } from '@yoke/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { notFound } from '../http/errors.ts';
import { readableSession, sessionIdOf, stayMember, writableSession } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { askAboutBackground, type Asked, askMachine, isProblem, type WorkspaceDeps } from '../workspace.ts';

const ActivityParams = z.object({ turnId: Id, activityId: ActivityId });
const ProcessParams = z.object({ processId: ProcessId });

/** What runs in the background of a session, as its machine sees it (ADR 0051). */
export function registerBackgroundRoutes(app: FastifyInstance, deps: WorkspaceDeps): void {
  // Neither of the two that only look keeps the machine awake: an open page asks again and again.
  app.get('/sessions/:sessionId/processes', async (request, reply) => {
    let activities: Activity[] = [];
    const task = { kind: 'processes' } as const;
    const { answer } = await askMachine(deps, request, reply, task, async (call) => {
      const session = await readableSession(call, sessionIdOf(request));
      activities = await listActivities(call.trx, call.ctx, session.id);
      return askAboutBackground(call, session, task);
    });
    return { items: knownProcesses(answer.processes, activities), nextCursor: null };
  });

  app.get(
    '/sessions/:sessionId/turns/:turnId/activities/:activityId/output',
    async (request, reply): Promise<ActivityOutput> => {
      const { turnId, activityId } = parse(ActivityParams, request.params);
      const { bytes: maxBytes } = parse(ActivityOutputQuery, request.query);
      const task = { kind: 'activity_output', turnId, activityId, maxBytes } as const;
      let asked: Asked | undefined;
      try {
        const { answer } = await askMachine(deps, request, reply, task, async (call) => {
          const session = await readableSession(call, sessionIdOf(request));
          const turn = await getTurn(call.trx, call.ctx, turnId);
          const activity = await getActivity(call.trx, call.ctx, { turnId, id: activityId });
          if (turn?.sessionId !== session.id || !activity) throw notFound('activity');
          asked = await askAboutBackground(call, session, task);
          return asked;
        });
        return { text: answer.text, bytes: answer.bytes };
      } catch (error) {
        // A command and its turn can end together, just when a page asks for the last lines. The machine has
        // forgotten it then, and the conversation has its end.
        if (!asked || !isProblem(error, 'not_found')) throw error;
        const { ctx, sessionId } = asked;
        const [tail = ''] = await withTenant(deps.db, ctx, (trx) =>
          readActivityTexts(trx, ctx, { sessionId, turnId, id: activityId }),
        );
        const text = endOf(tail, maxBytes);
        return { text, bytes: Buffer.byteLength(tail) };
      }
    },
  );

  app.post('/sessions/:sessionId/processes/:processId/stop', async (request, reply) => {
    const { processId } = parse(ProcessParams, request.params);
    const task = { kind: 'end_process', processId } as const;
    try {
      await askMachine(deps, request, reply, task, async (call) => {
        const { trx, ctx, now } = call;
        await stayMember(call);
        const session = await writableSession(call, sessionIdOf(request), 'session.message');
        await touchSession(trx, ctx, session.id, now);
        await appendUserAction(
          trx,
          {
            ...ctx,
            action: 'process.stop',
            target: { type: 'session', id: session.id },
            detail: { processId },
          },
          now,
        );
        return askAboutBackground(call, session, task);
      });
    } catch (error) {
      // It has ended just now, which is what was asked for.
      if (!isProblem(error, 'not_found')) throw error;
    }
    return reply.code(204).send();
  });
}

/** The last bytes of a text, without half a character in front. */
const endOf = (text: string, bytes: number): string =>
  Buffer.from(text)
    .subarray(-bytes)
    .toString('utf8')
    .replace(/^\uFFFD+/, '');

/**
 * Says which of them a harness told about. The machine knows nothing of that, only what runs. Of several
 * with the same command, those belong together that began closest to each other: a command can also be moved
 * to the background long after it began. What else the harness has to do with now is not in the background.
 */
export function knownProcesses(
  processes: readonly MachineProcess[],
  activities: readonly Activity[],
): BackgroundProcess[] {
  const pairs = activities
    .filter(({ kind, status }) => kind === 'background_command' && status === 'running')
    .flatMap((activity) => {
      const command = (activity.detail ?? activity.title).trim();
      return processes
        .filter((process) => process.command.trim() === command)
        .map((process) => ({
          ...{ activity, process },
          apart: Math.abs(Date.parse(activity.startedAt) - Date.parse(process.startedAt)),
        }));
    })
    .sort((a, b) => a.apart - b.apart);
  const known = new Map<MachineProcess, Activity>();
  const taken = new Set<Activity>();
  for (const { activity, process } of pairs) {
    if (known.has(process) || taken.has(activity)) continue;
    known.set(process, activity);
    taken.add(activity);
  }
  return processes.flatMap((found) => {
    const { attached = false, ...process } = found;
    const activity = known.get(found);
    // A step that an agent waits for, or a helper of the harness: both end by themselves.
    if (!activity && attached) return [];
    return { ...process, activity: activity ? { turnId: activity.turnId, id: activity.id } : null };
  });
}
