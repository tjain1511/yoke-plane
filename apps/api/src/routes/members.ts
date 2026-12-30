import { CreateInvitation, Id, MemberListQuery, PageQuery, type Role, UpdateMember } from '@yoke/contracts';
import {
  createInvitation,
  deleteMember,
  listConnectorGrants,
  listGitAccounts,
  listInvitations,
  listMembers,
  listActiveSessionIds,
  lockMemberRoles,
  lockSession,
  revokeInvitation,
  revokePersonalAccess,
  setMemberRole,
} from '@yoke/db';
import { canInvite, checkMemberChange, type MemberProblem } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { endGrants, takeGrants } from '../connector-oauth.ts';
import type { ApiDependencies } from '../dependencies.ts';
import type { GitAccounts } from '../git-accounts.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { idempotent } from '../http/idempotency.ts';
import { requirePermission, runInTenant, type TenantCall, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { endSession } from '../session-end.ts';
import { loadSettings } from '../settings.ts';

const MemberParams = z.object({ userId: Id });
const InvitationParams = z.object({ invitationId: Id });
const DAY_MS = 86_400_000;

const PROBLEMS: Record<MemberProblem, string> = {
  forbidden: 'your role does not allow member.manage',
  own_role_up: 'you cannot give yourself a higher role',
  only_owners: 'only an owner can make, change or remove an owner',
  last_owner: 'the last owner of an organization has to stay one',
  last_admin: 'an organization needs somebody who can manage it',
};

/** Checks a change of one member and returns their role before it. The rows stay locked. */
async function checkedChange(call: TenantCall, next: Role | null): Promise<{ userId: string; role: Role }> {
  const { trx, ctx } = call;
  requirePermission(call, 'member.manage');
  const { userId } = parse(MemberParams, call.request.params);
  const roles = await lockMemberRoles(trx, ctx);
  const role = roles.get(userId);
  if (!role) throw notFound('member');
  // The caller's own role may have changed while this request waited for the lock.
  const actor = { userId: ctx.userId, role: roles.get(ctx.userId) ?? 'viewer' };
  const allowed = checkMemberChange(actor, { userId, role }, next, [...roles.values()]);
  if (!allowed.ok) {
    const problem = allowed.error;
    const kept = problem === 'last_owner' || problem === 'last_admin';
    throw new ApiError(kept ? 'conflict' : 'forbidden', PROBLEMS[problem], {
      details: { reason: problem },
      denial: {
        permission: 'member.manage',
        targetType: 'user',
        targetId: userId,
        detail: { reason: problem },
      },
    });
  }
  return { userId, role };
}

/** Who belongs to the organization, and who is invited to. */
export function registerMemberRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: Pick<ApiDependencies, 'db' | 'clock' | 'secrets' | 'config'>,
  git: GitAccounts,
): void {
  const { secrets, config } = deps;
  app.get(
    '/members',
    tenant((call) => {
      requirePermission(call, 'org.read');
      return listMembers(call.trx, call.ctx, parse(MemberListQuery, call.request.query));
    }),
  );

  app.patch(
    '/members/:userId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      const { role } = parse(UpdateMember, call.request.body);
      const { userId, role: before } = await checkedChange(call, role);
      if (role !== before) {
        await setMemberRole(trx, ctx, { userId, role });
        await appendUserAction(
          trx,
          {
            ...ctx,
            action: 'member.role',
            target: { type: 'user', id: userId },
            detail: { before, after: role },
          },
          now,
        );
      }
      const { items } = await listMembers(trx, ctx, { userId, limit: 1 });
      return items[0];
    }),
  );

  // Ends everything they have running here and takes back what only they could use.
  app.delete('/members/:userId', async (request, reply) => {
    const removed = await runInTenant(deps, request, reply, async (call) => {
      const { trx, ctx, now } = call;
      const { userId, role } = await checkedChange(call, null);
      await deleteMember(trx, ctx, userId);
      let ended = 0;
      for (const sessionId of await listActiveSessionIds(trx, ctx, userId)) {
        const session = await lockSession(trx, ctx, sessionId);
        if (!session) continue;
        await endSession(trx, ctx, session, 'user_removed', now);
        ended++;
      }
      const signIns = await listConnectorGrants(trx, ctx, { userId });
      const ending = await takeGrants(deps, trx, ctx, signIns);
      const gitGrants = await git.takeGrants(trx, ctx, await listGitAccounts(trx, ctx, { userId }));
      const secretIds = await revokePersonalAccess(trx, ctx, { userId, now });
      for (const secretId of secretIds) await secrets.revoke(trx, ctx, secretId);
      await appendUserAction(
        trx,
        {
          ...ctx,
          action: 'member.remove',
          target: { type: 'user', id: userId },
          detail: { role, sessionsEnded: ended, credentialsRevoked: secretIds.length },
        },
        now,
      );
      return { ctx, ending, gitGrants };
    });
    await endGrants(deps, removed.ctx, removed.ending, request.log);
    await git.endGrants(removed.ctx, removed.gitGrants, request.log);
    return reply.code(204).send();
  });

  app.get(
    '/invitations',
    tenant((call) => {
      requirePermission(call, 'member.manage');
      const query = parse(PageQuery, call.request.query);
      return listInvitations(call.trx, call.ctx, { ...query, now: call.now });
    }),
  );

  app.post(
    '/invitations',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'member.manage');
      const input = parse(CreateInvitation, call.request.body);
      if (!canInvite(ctx, input.role)) {
        throw new ApiError('forbidden', PROBLEMS.only_owners, {
          denial: { permission: 'member.manage', targetType: 'invitation', targetId: null },
        });
      }
      call.reply.code(201);
      return idempotent(call, input, async () => {
        const { value: days } = (await loadSettings(trx, ctx, config))['invitation.lifetimeDays'];
        const expiresAt = new Date(now.getTime() + days * DAY_MS);
        const created = await createInvitation(trx, ctx, { ...input, now, expiresAt });
        if (!created.ok) {
          const already = created.error === 'already_member' ? 'a member' : 'invited';
          throw new ApiError('conflict', `somebody with this address is already ${already}`);
        }
        const { id } = created.value;
        const detail = { email: input.email, role: input.role };
        const target = { type: 'invitation', id };
        await appendUserAction(trx, { ...ctx, action: 'invitation.create', target, detail }, now);
        const [invitation] = (await listInvitations(trx, ctx, { id, limit: 1, now })).items;
        if (!invitation) throw new Error('the new invitation is missing');
        return invitation;
      });
    }),
  );

  app.delete(
    '/invitations/:invitationId',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'member.manage');
      const { invitationId } = parse(InvitationParams, call.request.params);
      if (!(await revokeInvitation(trx, ctx, { invitationId, now }))) throw notFound('pending invitation');
      const target = { type: 'invitation', id: invitationId };
      await appendUserAction(trx, { ...ctx, action: 'invitation.revoke', target }, now);
      call.reply.code(204);
      return undefined;
    }),
  );
}
