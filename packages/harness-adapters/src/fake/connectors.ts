import type { HarnessEvent, TurnConnector } from '@yoke/contracts';
import type { TurnInput } from '../adapter.ts';
import { parseKept } from '../claude-code/server-entry.ts';
import { callGatewayTool, probeServer } from './gateway-client.ts';

const RENEW_BEFORE_MS = 60_000;

const headersOf = ({ credential }: TurnConnector): Record<string, string> =>
  credential === null ? {} : { authorization: `Bearer ${parseKept(credential).entry.accessToken}` };

/** The connectors that the fake harness connects to itself. It gets another access as the real ones do. */
export class FakeConnectors {
  readonly #turn: TurnInput;
  #connectors: TurnConnector[];
  /** Those that nothing helps with any more. */
  readonly #missing = new Map<string, 'sign_in_required' | 'unavailable'>();
  #reported: string | undefined;

  constructor(turn: TurnInput) {
    this.#turn = turn;
    this.#connectors = [...(turn.connectors ?? [])];
  }

  has(name: string): boolean {
    return this.#connectors.some((one) => one.name === name);
  }

  /** What is new about them since the last time. */
  async look(): Promise<HarnessEvent[]> {
    if (this.#connectors.length === 0) return [];
    for (const { id, name, url } of this.#connectors) {
      const connector = await this.#current(name);
      if (this.#missing.has(id) || !connector) continue;
      let state = await probeServer(url, headersOf(connector));
      if (state === 'needs_sign_in') {
        const renewed = await this.#renew(connector, true);
        state = renewed ? await probeServer(url, headersOf(renewed)) : state;
      }
      if (state === 'needs_sign_in') this.#missing.set(id, 'sign_in_required');
      if (state === 'failed') this.#missing.set(id, 'unavailable');
    }
    const missing = [...this.#missing].map(([id, code]) => ({
      ...{ id, code },
      reason: code === 'unavailable' ? 'it cannot be reached' : 'its sign-in has ended',
    }));
    const text = JSON.stringify(missing);
    if (text === this.#reported) return [];
    this.#reported = text;
    return [{ type: 'connectors.reported', missing }];
  }

  async call(
    name: string,
    call: { name: string; args: unknown },
    signal: AbortSignal,
  ): Promise<{ ok: boolean; text: string }> {
    const connector = await this.#current(name);
    if (!connector) return { ok: false, text: 'there is no such server' };
    const first = await callGatewayTool(connector.url, call, signal, headersOf(connector));
    if (!first.refused) return first;
    const renewed = await this.#renew(connector, true);
    if (!renewed) {
      this.#missing.set(connector.id, 'sign_in_required');
      return { ok: false, text: 'the server wants a sign-in' };
    }
    return callGatewayTool(connector.url, call, signal, headersOf(renewed));
  }

  /** With an access that does not end at once. */
  async #current(name: string): Promise<TurnConnector | undefined> {
    const connector = this.#connectors.find((one) => one.name === name);
    const expiresAt = connector?.expiresAt;
    if (!connector || !expiresAt || Date.parse(expiresAt) - Date.now() > RENEW_BEFORE_MS) return connector;
    return (await this.#renew(connector, false)) ?? connector;
  }

  async #renew(connector: TurnConnector, refused: boolean): Promise<TurnConnector | undefined> {
    const answer = await this.#turn.renewConnector?.(connector, refused);
    if (!answer?.ok) return undefined;
    const { credential, version, expiresAt } = answer;
    const renewed = { ...connector, credential, version, expiresAt };
    this.#connectors = this.#connectors.map((one) => (one.id === connector.id ? renewed : one));
    return renewed;
  }
}
