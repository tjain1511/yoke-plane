/** Attempts at one delivery: about three hours with the delays below. */
export const MAX_DELIVERY_ATTEMPTS = 10;
/** Failed attempts in a row, over all deliveries, after which a subscription is disabled. */
export const MAX_CONSECUTIVE_FAILURES = 20;

/**
 * Seconds until the next attempt after the nth one: from 10 seconds, doubling up to an hour, plus up
 * to half as much again, so that receivers do not get everything at once after an outage. `random` is
 * from 0 to 1.
 */
export const deliveryDelaySeconds = (attempts: number, random: number): number =>
  Math.min(10 * 2 ** (attempts - 1), 3_600) * (1 + random / 2);
