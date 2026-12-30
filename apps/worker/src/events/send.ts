import { AddressNotAllowedError, checkPublicUrl, publicLookup } from '@yoke/config';
import { signBody, YOKE_SIGNATURE_HEADER } from '@yoke/secrets';
import { Agent, request } from 'undici';

const PUBLIC_ONLY = new Agent({ connect: { lookup: publicLookup } });
const ANYWHERE = new Agent();

export interface OutgoingEvent {
  url: string;
  secret: string;
  deliveryId: string;
  eventId: string;
  eventType: string;
  body: string;
  now: Date;
}

export type SendResult =
  { ok: true; responseStatus: number } | { ok: false; responseStatus: number | null; error: string };

export type EventSender = (event: OutgoingEvent) => Promise<SendResult>;

/**
 * One signed POST. Says why it failed in fixed words: the receiver's answer is not read, because the
 * delivery list would show it and make this a way to read what the platform can reach. For the same
 * reason redirects are not followed.
 */
export const createEventSender =
  ({ allowPrivate, timeoutMs }: { allowPrivate: boolean; timeoutMs: number }): EventSender =>
  async (event) => {
    try {
      const url = new URL(event.url);
      if (!allowPrivate) checkPublicUrl(url);
      const { statusCode, body } = await request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'yoke-webhooks/1',
          [YOKE_SIGNATURE_HEADER]: signBody(event.secret, event.body, event.now),
          'yoke-event-id': event.eventId,
          'yoke-event-type': event.eventType,
          'yoke-delivery-id': event.deliveryId,
        },
        body: event.body,
        // Checks the address that is connected to, whatever the name said before.
        dispatcher: allowPrivate ? ANYWHERE : PUBLIC_ONLY,
        signal: AbortSignal.timeout(timeoutMs),
      });
      body.on('error', () => undefined).destroy();
      if (statusCode >= 200 && statusCode < 300) return { ok: true, responseStatus: statusCode };
      return { ok: false, responseStatus: statusCode, error: `answered with status ${String(statusCode)}` };
    } catch (error) {
      return { ok: false, responseStatus: null, error: reason(error) };
    }
  };

function reason(error: unknown): string {
  if (error instanceof AddressNotAllowedError) return 'the address is not allowed';
  if (error instanceof Error && error.name === 'TimeoutError') return 'no answer in time';
  return 'could not connect';
}
