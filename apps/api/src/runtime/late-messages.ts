import type { Message } from '@yoke/contracts';
import {
  getActivity,
  getSession,
  getTurnInput,
  listUnfinishedTurns,
  lockSession,
  readActivityTexts,
  type RuntimeBinding,
  type TenantScope,
  type Trx,
  type Turn,
} from '@yoke/db';
import { isTurnActive, joinOf, messageAbout } from '@yoke/domain';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { refuseForCost } from '../cost-budgets.ts';
import { loadSettings, type SettingsConfig } from '../settings.ts';
import { failTurn } from '../turns.ts';

/** What the agent is told of a message: what it is about comes first. */
export async function textOf(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
  { body, about }: Message,
): Promise<string> {
  if (!about) return body;
  const activity = await getActivity(trx, tenant, { turnId: about.turnId, id: about.activityId });
  if (!activity) return body;
  const place = { sessionId, turnId: about.turnId, id: about.activityId };
  return messageAbout(activity, await readActivityTexts(trx, tenant, place), body);
}

export interface LateMessages {
  /** For the agent of this turn, in order. `messageId` names the message, `turnId` the turn that it waits for. */
  into: string;
  messages: { turnId: string; messageId: string; text: string }[];
  /** One that only a turn of its own can answer waits for the end of the turn that runs. */
  finish: boolean;
}

/**
 * What becomes of the messages that wait while a turn runs (ADR 0051): the agent gets it in that turn, once it
 * has nothing to do or when a person does not want to wait, or the turn is to end soon. Undefined: no turn
 * runs, or nothing is due.
 */
export async function lateMessages(
  trx: Trx,
  binding: RuntimeBinding,
  {
    config,
    takesMessages,
    redeliver,
    now,
  }: { config: SettingsConfig; takesMessages: boolean; redeliver: boolean; now: Date },
): Promise<LateMessages | undefined> {
  const { sessionId, generation } = binding;
  await lockSession(trx, binding, sessionId);
  const turns = await listUnfinishedTurns(trx, binding, sessionId);
  const active = turns.find((turn) => isTurnActive(turn.status) && turn.generation === generation);
  const queued = turns.filter(({ status }) => status === 'queued');
  if (!active || queued.length === 0) return undefined;
  const session = await getSession(trx, binding, sessionId);
  if (!session) return undefined;
  const supported = takesMessages && getHarnessAdapter(session.harness).capabilities().background.messages;
  const running = {
    ...active,
    waiting: active.waitingSince !== null,
    stopping: active.interruptRequestedAt !== null,
  };
  const due: LateMessages = { into: active.id, messages: [], finish: false };
  for (const turn of queued) {
    const hurried = turn.sendNowAt !== null;
    // Nothing overtakes one that waits for its own turn, unless a person wants it to.
    if (due.finish && !hurried) continue;
    if (turn.joinDeliveredAt !== null && !redeliver) continue;
    const input = await getTurnInput(trx, binding, turn.id);
    if (!input) continue;
    const join = supported
      ? joinOf({ ...turn, hurried, hasImages: (input.attachments ?? []).length > 0 }, running)
      : 'never';
    if (join === 'never') due.finish ||= redeliver || active.finishDeliveredAt === null;
    if (join !== 'now') continue;
    if (
      turn.joinDeliveredAt === null &&
      (await isRefused(trx, binding, { config, session, active, turn, now }))
    ) {
      continue;
    }
    due.messages.push({
      turnId: turn.id,
      messageId: input.id,
      text: await textOf(trx, binding, sessionId, input),
    });
  }
  return due;
}

/** Whether the month's budget is used up, which ends the message as it would end its own turn. */
async function isRefused(
  trx: Trx,
  binding: RuntimeBinding,
  {
    config,
    session: { id: sessionId, projectId, ownerUserId },
    active,
    turn,
    now,
  }: {
    config: SettingsConfig;
    session: { id: string; projectId: string; ownerUserId: string };
    active: Turn;
    turn: Turn;
    now: Date;
  },
): Promise<boolean> {
  const settings = await loadSettings(trx, binding, config, { projectId, userId: ownerUserId });
  const payer = { projectId, ownerUserId, accountId: active.account?.id, now };
  const error = await refuseForCost(trx, binding, settings, { ...payer, turnId: turn.id, sessionId });
  if (error === null) return false;
  await failTurn(trx, binding, turn, error, now);
  return true;
}
