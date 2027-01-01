import type { ConnectorsReported, TurnConnector } from '@yoke/contracts';

/**
 * The connectors that a harness connects to itself (ADR 0053), while a turn runs: a new access before the
 * one that is there ends, another one when the server refuses it, and what does not work for the report.
 */

/** What the control plane answers to a request for another access. */
export type RenewedAccess =
  | ({ ok: true } & Pick<TurnConnector, 'version' | 'expiresAt'> & { credential: string })
  | { ok: false; ended: boolean; error: string };

/** `refused`: the server did not take the one that is there. Otherwise it is about to end. */
export type RenewConnector = (
  connector: Pick<TurnConnector, 'id' | 'version'>,
  refused: boolean,
) => Promise<RenewedAccess>;

export type ConnectorState =
  | { state: 'connected' }
  /** The server wants another access, or a sign-in. */
  | { state: 'refused' }
  /** It may still connect. */
  | { state: 'pending' }
  | { state: 'failed'; problem: string };

type Missing = ConnectorsReported['missing'];

export interface ConnectorWatchOptions {
  connectors: readonly TurnConnector[];
  renew: RenewConnector | undefined;
  /** Puts the access of these in the place where the harness looks for it. All of them each time. */
  write(connectors: readonly TurnConnector[]): Promise<void>;
  /** Makes the harness use it. */
  reconnect(connector: TurnConnector): void;
  /** Asks the harness how they are. `seen` has to follow. */
  look(): void;
  report(missing: Missing): void;
  /** Work that may fail the turn. */
  background(work: () => Promise<void>): void;
}

/** Before its end, so that a call in between finds it still good. */
const RENEW_BEFORE_MS = 60_000;
const SOONEST_MS = 5_000;
const TRY_AGAIN_MS = 30_000;
/** More does not fit into a timer. */
const LONGEST_MS = 2 ** 31 - 1;
const LOOK_AGAIN_MS = 1_000;
const MAX_LOOKS = 20;
/** One refusal is not answered more often than this, whatever the server does. */
const REFUSED_AGAIN_MS = 60_000;

const SIGN_IN: Omit<Missing[number], 'id'> = {
  code: 'sign_in_required',
  reason: 'its sign-in has ended',
};

export class ConnectorWatch {
  readonly #options: ConnectorWatchOptions;
  #connectors: readonly TurnConnector[];
  readonly #timers = new Map<string, NodeJS.Timeout>();
  #lookTimer: NodeJS.Timeout | undefined;
  #looks = 0;
  readonly #refusedAt = new Map<string, number>();
  readonly #ended = new Map<string, Omit<Missing[number], 'id'>>();
  #reported: string | undefined;
  #closed = false;

  constructor(options: ConnectorWatchOptions) {
    this.#options = options;
    this.#connectors = options.connectors;
  }

  /** The harness runs. */
  start(): void {
    if (this.#connectors.length === 0) return;
    for (const connector of this.#connectors) this.#renewInTime(connector);
    this.#options.look();
  }

  has(name: string): boolean {
    return this.#connectors.some((one) => one.name === name);
  }

  /** A tool of this connector failed, which may be because the server does not know the person any more. */
  toolFailed(name: string): void {
    if (!this.has(name) || this.#closed) return;
    this.#looks = 0;
    this.#options.look();
  }

  /** What the harness says about them. Those that it does not know are missing. */
  seen(states: ReadonlyMap<string, ConnectorState>): void {
    if (this.#closed) return;
    const missing: Missing = [];
    let isSettled = true;
    for (const connector of this.#connectors) {
      const { id, name, credential } = connector;
      const now = states.get(name) ?? { state: 'failed', problem: 'the harness did not connect to it' };
      const ended = this.#ended.get(id);
      if (now.state === 'connected') this.#ended.delete(id);
      else if (now.state === 'pending') isSettled = false;
      else if (now.state === 'failed') {
        missing.push({ id, code: 'unavailable', reason: now.problem || 'it cannot be reached' });
      } else if (ended) missing.push({ id, ...ended });
      else if (credential === null)
        missing.push({ id, code: 'sign_in_required', reason: 'it wants a sign-in' });
      else if (this.#mayRenew(id)) {
        isSettled = false;
        this.#options.background(() => this.#renew(connector, true));
      } else missing.push({ id, ...SIGN_IN });
    }
    if (isSettled) this.#report(missing);
    else this.#lookAgain(missing);
  }

  #mayRenew(id: string): boolean {
    const before = this.#refusedAt.get(id);
    if (!this.#options.renew || (before !== undefined && Date.now() - before < REFUSED_AGAIN_MS))
      return false;
    this.#refusedAt.set(id, Date.now());
    return true;
  }

  #lookAgain(missing: Missing): void {
    clearTimeout(this.#lookTimer);
    if (++this.#looks > MAX_LOOKS) {
      this.#report(missing);
      return;
    }
    this.#lookTimer = setTimeout(() => {
      this.#options.look();
    }, LOOK_AGAIN_MS);
  }

  #report(missing: Missing): void {
    const text = JSON.stringify(missing);
    if (text === this.#reported) return;
    this.#reported = text;
    this.#options.report(missing);
  }

  #renewInTime(connector: TurnConnector, soonest = SOONEST_MS): void {
    const { id, expiresAt } = connector;
    clearTimeout(this.#timers.get(id));
    if (this.#closed || expiresAt === null || !this.#options.renew) return;
    const left = Date.parse(expiresAt) - Date.now() - RENEW_BEFORE_MS;
    const wait = Math.min(Math.max(left, soonest), LONGEST_MS);
    const timer = setTimeout(() => {
      if (Date.parse(expiresAt) - Date.now() > RENEW_BEFORE_MS) this.#renewInTime(connector);
      else this.#options.background(() => this.#renew(connector, false));
    }, wait);
    this.#timers.set(id, timer);
  }

  async #renew(connector: TurnConnector, refused: boolean): Promise<void> {
    const answer = await this.#options.renew?.(connector, refused);
    if (this.#closed || !answer) return;
    if (!answer.ok) {
      if (answer.ended) this.#ended.set(connector.id, SIGN_IN);
      else this.#renewInTime(connector, TRY_AGAIN_MS);
      if (refused && !answer.ended) {
        this.#ended.set(connector.id, { code: 'unavailable', reason: answer.error });
      }
      if (refused) this.#options.look();
      return;
    }
    const { credential, version, expiresAt } = answer;
    const renewed = { ...connector, credential, version, expiresAt };
    this.#connectors = this.#connectors.map((one) => (one.id === connector.id ? renewed : one));
    this.#ended.delete(connector.id);
    await this.#options.write(this.#connectors);
    this.#renewInTime(renewed);
    if (!refused) return;
    this.#options.reconnect(renewed);
    this.#options.look();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#lookTimer);
    for (const timer of this.#timers.values()) clearTimeout(timer);
  }
}
