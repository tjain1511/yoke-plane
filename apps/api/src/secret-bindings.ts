import type { PutSessionSecretBindings, SecretBindingView, SessionSecretBindingList } from '@yoke/contracts';
import {
  type AwsSignIn,
  type BindingSession,
  getCurrentMachines,
  listAwsSignIns,
  listSecretBindings,
  type SecretBinding,
  setGithubTokenWanted,
  setSessionSecretBindings,
  splitSessionSecretBindings,
  type TenantContext,
  type Trx,
  wantsGithubToken,
} from '@yoke/db';
import { bindingConflict, effectiveSecrets, mayLeaveOut, type Problem } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { awsSignInState } from './aws-sign-ins.ts';
import { ApiError, notFound } from './http/errors.ts';
import { githubTokenView, planGithubToken } from './github-token.ts';
import { type Action, requirePermission } from './http/tenant.ts';
import { loadSettings, type SettingsConfig } from './settings.ts';

interface Viewer {
  userId: string;
  now: Date;
  signIns: ReadonlyMap<string, AwsSignIn>;
}

/** Why the next turn will not get it, as far as is known without asking anybody. */
function problemOf(
  { config, disabledAt, failure, createdAt }: SecretBinding['source'],
  signIn: AwsSignIn | undefined,
  now: Date,
): (Problem & { since: Date }) | null {
  if (disabledAt) return { code: 'disabled', reason: 'it is disabled', since: disabledAt };
  const code = 'sign_in_required';
  if (config.kind === 'aws_sso') {
    if (!signIn) return { code, reason: 'nobody has signed in to AWS for it yet', since: createdAt };
    if (awsSignInState(signIn, now) === 'ended') {
      const since = failure?.since ?? signIn.endsAt ?? signIn.signedInAt ?? createdAt;
      return { code, reason: 'its AWS sign-in has expired', since };
    }
  }
  return failure;
}

const bindingView = (
  { id, source, projectId, mode, delivery, createdAt }: SecretBinding,
  { userId, now, signIns }: Viewer,
): SecretBindingView => {
  const signIn = signIns.get(source.id);
  const problem = problemOf(source, signIn, now);
  return {
    id,
    source: {
      id: source.id,
      name: source.name,
      kind: source.config.kind,
      status: source.disabledAt ? 'disabled' : 'active',
      scope: source.ownerUserId === null ? 'organization' : 'personal',
      required: source.required,
      problem: problem && { code: problem.code, reason: problem.reason, since: problem.since.toISOString() },
      signIn: signIn
        ? {
            status: awsSignInState(signIn, now),
            endsAt: signIn.endsAt?.toISOString() ?? null,
            own: signIn.userId === userId,
          }
        : null,
    },
    projectId,
    mode,
    delivery,
    createdAt: createdAt.toISOString(),
  };
};

/** Shows bindings to the caller, with how their connections are. */
export async function bindingViews(
  trx: Trx,
  ctx: TenantContext,
  bindings: readonly SecretBinding[],
  now: Date,
): Promise<SecretBindingView[]> {
  const portals = bindings.some(({ source }) => source.config.kind === 'aws_sso');
  const signIns = new Map(
    (portals ? await listAwsSignIns(trx, ctx) : []).map((signIn) => [signIn.sourceId, signIn]),
  );
  return bindings.map((binding) => bindingView(binding, { userId: ctx.userId, now, signIns }));
}

export async function sessionBindings(
  trx: Trx,
  ctx: TenantContext,
  config: SettingsConfig,
  session: BindingSession,
  now: Date,
): Promise<SessionSecretBindingList> {
  const whose = { projectId: session.projectId, userId: session.ownerUserId };
  const settings = await loadSettings(trx, ctx, config, whose);
  const { counting, leftOut } = await splitSessionSecretBindings(trx, ctx, session);
  const views = await bindingViews(trx, ctx, counting, now);
  const chosen = new Set(counting.flatMap((one) => (one.chosen ? one.id : [])));
  const effective = effectiveSecrets(counting);
  const github = await planGithubToken(trx, ctx, { session, settings, effective, now });
  const machine = (await getCurrentMachines(trx, ctx, [session.id])).get(session.id);
  return {
    items: views.map((view) => ({ ...view, chosen: chosen.has(view.id) })),
    leftOut: await bindingViews(trx, ctx, leftOut, now),
    availability: settings['secrets.availability'].value,
    outdatedMachine: machine?.status === 'running' && machine.takesEnvironment === false,
    githubToken: githubTokenView(github),
    nextCursor: null,
  };
}

/**
 * Gives a session exactly these optional bindings, next to those that count for all of its project, and
 * leaves out the named ones of those. Also says whether it gets the token of the GitHub connection.
 * The caller owns the session, whose row is locked or new.
 */
export async function chooseSecretBindings(
  call: Action,
  session: BindingSession,
  { bindingIds, leftOutBindingIds, githubToken }: PutSessionSecretBindings,
): Promise<void> {
  const { trx, ctx, now } = call;
  const target = { type: 'session', id: session.id };
  requirePermission(call, 'secret_source.use', target);
  if (githubToken !== undefined && githubToken !== (await wantsGithubToken(trx, ctx, session.id))) {
    await setGithubTokenWanted(trx, ctx, session.id, githubToken);
    const detail = { wanted: githubToken };
    await appendUserAction(trx, { ...ctx, action: 'session.github_token', target, detail }, now);
  }
  const { projectId, ownerUserId: userId } = session;
  const bindings = await listSecretBindings(trx, ctx, { projectId, userId });
  const offered = new Map(bindings.map((one) => [one.id, one]));
  const before = await splitSessionSecretBindings(trx, ctx, session);
  const kept = new Set(before.counting.flatMap((one) => (one.chosen ? one.id : [])));
  const without = new Set(before.leftOut.map(({ id }) => id));
  const leftOut = new Set(leftOutBindingIds ?? without);
  for (const id of leftOut) {
    const binding = offered.get(id);
    if (binding?.mode !== 'always') throw notFound('secret binding');
    if (!mayLeaveOut(binding, binding.source.required)) {
      throw new ApiError('conflict', `sessions need the connection "${binding.source.name}"`);
    }
  }
  const chosen: SecretBinding[] = [];
  for (const id of bindingIds) {
    const binding = offered.get(id);
    if (binding?.mode !== 'optional') throw notFound('secret binding');
    if (binding.source.disabledAt && !kept.has(id)) {
      throw new ApiError('conflict', `the connection "${binding.source.name}" is disabled`);
    }
    for (const other of chosen) {
      const both = bindingConflict(other, binding);
      if (both === null) continue;
      const names = `"${other.source.name}" and "${binding.source.name}"`;
      throw new ApiError('conflict', `the secret sources ${names} both set ${both}`);
    }
    chosen.push(binding);
  }
  const ids = new Set(bindingIds);
  const granted = bindingIds.filter((id) => !kept.has(id));
  const revoked = [...kept].filter((id) => !ids.has(id));
  const omitted = [...leftOut].filter((id) => !without.has(id));
  const restored = [...without].filter((id) => !leftOut.has(id));
  if ([granted, revoked, omitted, restored].every(({ length }) => length === 0)) return;
  const sets = { bindingIds, leftOutBindingIds: [...leftOut] };
  await setSessionSecretBindings(trx, ctx, { sessionId: session.id, ...sets, now });
  const detail = { granted, revoked, leftOut: omitted, restored };
  await appendUserAction(trx, { ...ctx, action: 'session.secret_bindings', target, detail }, now);
}
