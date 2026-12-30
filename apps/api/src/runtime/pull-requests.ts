import type { PullRequestAnswer, PullRequestAsk } from '@yoke/contracts';
import {
  getMachine,
  listUnfinishedTurns,
  listUserOrganizations,
  lockSession,
  type RuntimeBinding,
  setRepositoryChanges,
  type Trx,
  withTenant,
} from '@yoke/db';
import { can, isLiveMachine, isTurnActive } from '@yoke/domain';
import { ApiError } from '../http/errors.ts';
import {
  type InSession,
  openPullRequest,
  refreshPullRequest,
  repositoryOf,
  suggestedText,
} from '../session-repository.ts';
import type { RuntimeDeps } from './connection.ts';

type Deps = Pick<RuntimeDeps, 'db' | 'clock' | 'config' | 'git'>;

const refusal = (message: string) => new ApiError('forbidden', message);

/**
 * What the agent of a running turn gets when it opens the pull request of its session or looks at it. It
 * acts as the owner of the session, with what the owner may do now. The account stays here.
 */
export async function answerPullRequestRequest(
  deps: Deps,
  binding: RuntimeBinding,
  { turnId, repositoryId, ask }: { turnId: string; repositoryId?: string | undefined; ask: PullRequestAsk },
): Promise<PullRequestAnswer> {
  const { db, clock, config } = deps;
  const { sessionId, organizationId, generation, machineId } = binding;
  const place = { sessionId, repositoryId };
  const organizationOf = async (trx: Trx, userId: string) =>
    (await listUserOrganizations(trx, userId)).find(({ id }) => id === organizationId);
  const inSession: InSession = (work) =>
    withTenant(db, binding, async (trx) => {
      const session = await lockSession(trx, binding, sessionId);
      const machine = await getMachine(trx, binding, machineId);
      if (session?.status !== 'open' || !machine || !isLiveMachine(machine.status)) {
        throw refusal('the session is over');
      }
      const turn = (await listUnfinishedTurns(trx, binding, sessionId)).find(({ id }) => id === turnId);
      if (!turn || !isTurnActive(turn.status) || turn.generation !== generation) {
        throw refusal('the turn is over');
      }
      const { ownerUserId: userId } = session;
      const role = (await organizationOf(trx, userId))?.role;
      if (role === undefined || !can(role, 'repository.change')) {
        throw refusal('the owner of the session may not change its repository');
      }
      return work({ trx, ctx: { organizationId, userId, role }, now: clock.now() }, session);
    });
  try {
    let created = false;
    if (ask.kind === 'create') {
      const text = await inSession(async ({ trx, ctx, now }, session) => {
        const held = await repositoryOf(trx, ctx, place);
        if (held.status !== 'ready' || held.generation !== generation) {
          throw refusal('the repository is not on this machine');
        }
        await setRepositoryChanges(trx, ctx, held.id, { changes: ask.changes, now });
        const slug = (await organizationOf(trx, ctx.userId))?.slug ?? '';
        const offered = suggestedText(config, session, ask.changes, slug);
        return { title: ask.title ?? offered.title, body: ask.body ?? offered.body, draft: ask.draft };
      });
      const { title, body, draft } = text;
      const input = { title, body, ...(draft !== undefined && { draft }) };
      ({ created } = await openPullRequest(deps, inSession, input, {
        repositoryId,
        base: ask.base,
        detail: { by: 'agent', turnId },
      }));
    } else {
      await inSession(() => Promise.resolve());
      await refreshPullRequest(deps, binding, place, { force: true });
    }
    const pullRequest = await inSession(
      async ({ trx, ctx }) => (await repositoryOf(trx, ctx, place)).pullRequest ?? null,
    );
    return { ok: true, pullRequest, created };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { ok: false, error: error.message };
  }
}
