import { compactCommand, type ControlFrame, type Message, type TurnChoice } from '@yoke/contracts';
import {
  getActivity,
  getJoinedChoice,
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
import { isSameChoice, isTurnActive, joinOf, messageAbout } from '@yoke/domain';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import type { ApiConfig } from '../config.ts';
import { refuseForCost } from '../cost-budgets.ts';
import { harnessToolRules } from '../harness-connectors.ts';
import { loadSettings, type SettingsConfig } from '../settings.ts';
import { choiceForAgent, GATEWAY_TOOL_RULE } from '../turn-choice.ts';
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

const isCompaction = (message: Pick<Message, 'body'> | undefined) =>
  message !== undefined && compactCommand(message.body) !== undefined;

export interface DueMessage {
  /** The turn that the message waits for. */
  waitingTurnId: string;
  frame: Extract<ControlFrame, { type: 'turn.message' }>;
}

/**
 * The messages that the agent of the running turn is to get now, in order (ADR 0051): all that wait once it
 * has nothing to do, and before that the ones for which a person does not want to wait. The others wait for
 * the agent, and never for what runs in the background.
 */
export async function lateMessages(
  trx: Trx,
  binding: RuntimeBinding,
  {
    config,
    redeliver,
    now,
  }: { config: SettingsConfig & Pick<ApiConfig, 'YOKE_DEV_TOOL_RULES'>; redeliver: boolean; now: Date },
): Promise<DueMessage[]> {
  const { sessionId, generation } = binding;
  await lockSession(trx, binding, sessionId);
  const turns = await listUnfinishedTurns(trx, binding, sessionId);
  const active = turns.find((turn) => isTurnActive(turn.status) && turn.generation === generation);
  const queued = turns.filter(({ status }) => status === 'queued');
  if (!active || queued.length === 0) return [];
  // Nothing can be said to an agent while its conversation is made shorter.
  if (isCompaction(await getTurnInput(trx, binding, active.id))) return [];
  const session = await getSession(trx, binding, sessionId);
  if (!session || !getHarnessAdapter(session.harness).capabilities().background.messages) return [];
  const { status } = active;
  const running = {
    status,
    waiting: active.waitingSince !== null,
    stopping: active.interruptRequestedAt !== null,
  };
  let choice: TurnChoice = (await getJoinedChoice(trx, binding, active.id)) ?? active;
  /** The agent was given one that it has not read yet. */
  let unread = false;
  /** One waits, which only those overtake for which a person wants it. */
  let held = false;
  const due: DueMessage[] = [];
  for (const turn of queued) {
    const isGiven = turn.joinDeliveredAt !== null;
    if (isGiven && !redeliver) {
      choice = turn;
      unread = true;
      continue;
    }
    const hurried = turn.sendNowAt !== null;
    const isDue =
      (isGiven && !running.stopping) ||
      (joinOf({ ...turn, hurried }, { ...running, ...choice }) === 'now' &&
        (!held || hurried) &&
        // What it chooses would count for the one before it, too.
        (!unread || isSameChoice(turn, choice)));
    const input = isDue ? await getTurnInput(trx, binding, turn.id) : undefined;
    if (!input) {
      held = true;
      continue;
    }
    // It waits for a turn of its own, and holds up nothing that the agent can read before that.
    if (isCompaction(input)) continue;
    if (!isGiven && (await isRefused(trx, binding, { config, session, active, turn, now }))) continue;
    const { attachments } = input;
    const uses = choiceForAgent(config, session, turn);
    const connectorRules = await harnessToolRules(trx, binding, session, uses.permissionMode);
    const toolRules = [...uses.toolRules, GATEWAY_TOOL_RULE, ...connectorRules];
    due.push({
      waitingTurnId: turn.id,
      frame: {
        type: 'turn.message',
        turnId: active.id,
        messageId: input.id,
        text: await textOf(trx, binding, sessionId, input),
        ...(attachments && { images: { turnId: turn.id, items: attachments } }),
        choice: { ...uses, toolRules },
      },
    });
    choice = turn;
    unread = true;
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
