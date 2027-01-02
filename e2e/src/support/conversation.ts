import {
  type AnswerApproval,
  type Approval,
  AuditEntry,
  type CreateSession,
  Message,
  page,
  PostMessageAccepted,
  Project,
  Session,
  type SessionEvent,
  type TurnChange,
} from '@yoke/contracts';
import { onTestFinished } from 'vitest';
import { type Browser, ORGANIZATION, post } from './browser.ts';
import { type EventOf, EventStream } from './event-stream.ts';
import { PROMPT, START, until } from './settings.ts';
import { type MachineRow, machinesOf } from './stack.ts';

export const ORG = `/orgs/${ORGANIZATION}`;

/** All of it, newest first. A single page would miss an entry after which others wrote a hundred more. */
export async function auditLog(admin: Browser): Promise<AuditEntry[]> {
  const entries: AuditEntry[] = [];
  for (let cursor: string | null = ''; cursor !== null;) {
    const next: string = cursor === '' ? '' : `&cursor=${cursor}`;
    const { items, nextCursor } = await admin.get(`${ORG}/audit?limit=100${next}`, page(AuditEntry));
    entries.push(...items);
    cursor = nextCursor;
  }
  return entries;
}

type HarnessChoice = Partial<
  Pick<
    CreateSession,
    | 'harness'
    | 'harnessAccountId'
    | 'providerProfileId'
    | 'connectorIds'
    | 'skillIds'
    | 'pluginIds'
    | 'repository'
    | 'repositories'
    | 'model'
    | 'reasoningEffort'
    | 'permissionMode'
    | 'title'
    | 'idleTimeoutSeconds'
    | 'maxLifetimeSeconds'
  >
>;

/** Callers may pass just the connector IDs. */
const choiceOf = (choice: HarnessChoice | string[]): HarnessChoice =>
  Array.isArray(choice) ? { connectorIds: choice } : choice;

export async function newSession(
  browser: Browser,
  firstMessage?: string,
  choice: HarnessChoice | string[] = {},
): Promise<object> {
  const { harness = 'fake', ...others } = choiceOf(choice);
  const { items } = await browser.get(`${ORG}/projects`, page(Project));
  return {
    projectId: items[0]?.id,
    harness,
    ...others,
    ...(firstMessage !== undefined && { firstMessage }),
  };
}

type TurnEnd = EventOf<'turn.completed' | 'turn.failed' | 'turn.interrupted'>;
const isTurnEnd = (event: SessionEvent): event is TurnEnd =>
  event.type === 'turn.completed' || event.type === 'turn.failed' || event.type === 'turn.interrupted';

/** A session of its own for one test, with its owner's browser watching it from the first event. */
export class Conversation {
  readonly browser: Browser;
  readonly id: string;
  readonly path: string;
  readonly stream: EventStream;

  private constructor(browser: Browser, id: string, stream: EventStream) {
    this.browser = browser;
    this.id = id;
    this.path = `${ORG}/sessions/${id}`;
    this.stream = stream;
  }

  /** The session is ended, and its machine with it, when the test is over, unless it is kept open. */
  static async start(
    browser: Browser,
    firstMessage?: string,
    options: (HarnessChoice & { keepOpen?: boolean }) | string[] = {},
  ): Promise<Conversation> {
    const { keepOpen = false, ...choice } = choiceOf(options) as HarnessChoice & { keepOpen?: boolean };
    const input = await newSession(browser, firstMessage, choice);
    const { id } = await browser.post(`${ORG}/sessions`, Session, input);
    const stream = await EventStream.open(browser, `${ORG}/sessions/${id}/events`, 0);
    const conversation = new Conversation(browser, id, stream);
    if (keepOpen) return conversation;
    onTestFinished(async () => {
      stream.close();
      if ((await conversation.session()).status === 'open') await conversation.end();
    });
    return conversation;
  }

  /** The same session in a new tab. Nothing ends it when the test is over. */
  static async reopen(browser: Browser, id: string): Promise<Conversation> {
    return new Conversation(browser, id, await EventStream.open(browser, `${ORG}/sessions/${id}/events`, 0));
  }

  session = (): Promise<Session> => this.browser.get(this.path, Session);
  end = (): Promise<Session> => this.browser.post(`${this.path}/end`, Session);
  messages = async (): Promise<Message[]> =>
    (await this.browser.get(`${this.path}/messages`, page(Message))).items;

  /** Posts a message and returns the ID of its turn. */
  async send(body: string, change: TurnChange = {}): Promise<string> {
    const input = { body, ...change };
    return (await this.browser.post(`${this.path}/messages`, PostMessageAccepted, input)).turnId;
  }
  /** The turn of the message the session was created with. */
  async firstTurn(): Promise<string> {
    const turnId = (await this.messages())[0]?.turnId;
    if (!turnId) throw new Error('the session has no first message');
    return turnId;
  }

  /** Waits until a turn is over, which may include starting a machine for it. */
  turnEnd(turnId: string, limitSeconds = START): Promise<TurnEnd> {
    return until(`the end of the turn`, limitSeconds, () => this.stream.ofTurn(turnId).find(isTurnEnd));
  }
  /** Waits until a turn is over and returns its answer. Fails when it did not complete. */
  async answer(turnId: string, limitSeconds = START): Promise<string> {
    const end = await this.turnEnd(turnId, limitSeconds);
    if (end.type !== 'turn.completed') throw new Error(`the turn ended with ${JSON.stringify(end)}`);
    const answers = this.stream.all('message.completed').filter((event) => event.turnId === turnId);
    return answers.map(({ message }) => message.body).join('\n');
  }
  ask = async (body: string, limitSeconds = START): Promise<string> =>
    this.answer(await this.send(body), limitSeconds);

  async approval(turnId: string, limitSeconds = START): Promise<Approval> {
    const { approval } = await this.stream.next(
      'approval.required',
      limitSeconds,
      (event) => event.turnId === turnId,
    );
    return approval;
  }
  decide(
    approval: Approval,
    decision: AnswerApproval['decision'],
    by: Browser = this.browser,
    remember?: AnswerApproval['remember'],
  ): Promise<string> {
    return by.refusal(`${this.path}/approvals/${approval.id}`, post({ decision, remember }));
  }

  /** The newest generation of the machine. */
  async machine(): Promise<MachineRow> {
    const machine = (await machinesOf(this.id)).at(-1);
    if (!machine) throw new Error('the session has no machine');
    return machine;
  }
  machineToBe(status: MachineRow['status'], limitSeconds = PROMPT): Promise<MachineRow> {
    return until(`the machine to be ${status}`, limitSeconds, async () => {
      const machine = await this.machine();
      return machine.status === status && machine;
    });
  }
}
