import { createHmac, randomUUID } from 'node:crypto';
import { CreatedApiToken, ErrorEnvelope, PublicEvent, type TokenScope } from '@yoke/contracts';
import { onTestFinished } from 'vitest';
import { z } from 'zod';
import type { Browser } from './browser.ts';
import { ORG } from './conversation.ts';

// Other systems: they have no browser, and speak to the api with a token or a signature. Signatures
// are made here by the documented rules, not with the product's own code.

export const API = 'http://api:8080';
const RECEIVER = 'http://receiver:8718';

/** A program with an API token. Paths start below /api/v1. */
export class Program {
  readonly token: string;
  constructor(token: string) {
    this.token = token;
  }

  /** With a service token, which is revoked after the test together with its sessions. */
  static async withServiceToken(admin: Browser, scopes: TokenScope[]): Promise<Program> {
    const input = { name: 'e2e', role: 'member', scopes, expiresInDays: 1 };
    const { id, token } = await admin.post(`${ORG}/tokens`, CreatedApiToken, input);
    onTestFinished(async () => {
      await admin.call(`${ORG}/tokens/${id}`, { method: 'DELETE' });
    });
    return new Program(token);
  }

  fetch(path: string, method = 'GET', body?: unknown, key: string = randomUUID()): Promise<Response> {
    return fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(method === 'POST' && { 'idempotency-key': key }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }
  async ask<T extends z.ZodType>(
    schema: T,
    path: string,
    method?: string,
    body?: unknown,
    key?: string,
  ): Promise<z.output<T>> {
    const response = await this.fetch(path, method, body, key);
    const answer: unknown = await response.json();
    if (!response.ok) throw new Error(`refused with ${String(response.status)}: ${JSON.stringify(answer)}`);
    return schema.parse(answer);
  }
}

const hmac = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('hex');

/** Sends a webhook as another system does. `signedAt` and `secret` can be wrong on purpose. */
export async function sendWebhook(
  { path, secret }: { path: string; secret: string },
  payload: object,
  { deliveryId, signedAt = Date.now() }: { deliveryId?: string; signedAt?: number } = {},
): Promise<{ status: number; duplicate: boolean; body: unknown }> {
  const body = JSON.stringify(payload);
  const t = String(Math.floor(signedAt / 1000));
  const response = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'yoke-signature': `t=${t},v1=${hmac(secret, `${t}.${body}`)}`,
      ...(deliveryId !== undefined && { 'yoke-delivery-id': deliveryId }),
    },
    body,
  });
  return {
    status: response.status,
    duplicate: response.headers.get('yoke-duplicate') === 'true',
    body: await response.json(),
  };
}
export const errorCode = (body: unknown): string => ErrorEnvelope.parse(body).error.code;

const Received = z.array(
  z.object({
    path: z.string(),
    headers: z.record(z.string(), z.unknown()),
    body: z.string(),
    status: z.number(),
  }),
);
export const receiverUrl = (path: string): string => `${RECEIVER}${path}`;

/** What the receiver got at a path. Throws when a signature is wrong. */
export async function receivedEvents(
  path: string,
  secret: string,
): Promise<{ event: PublicEvent; status: number }[]> {
  const requests = Received.parse(await (await fetch(`${RECEIVER}/received`)).json());
  return requests
    .filter((request) => request.path === path)
    .map(({ headers, body, status }) => {
      const signature = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(headers['yoke-signature']));
      const [, t = '', given] = signature ?? [];
      if (given !== hmac(secret, `${t}.${body}`)) throw new Error('an event with a wrong signature');
      const event = PublicEvent.parse(JSON.parse(body));
      if (headers['yoke-event-id'] !== event.id) throw new Error('an event with another ID in its header');
      return { event, status };
    });
}
