import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

const seconds = z.coerce.number().int().positive();

/** From deploy/compose/e2e.yaml, where the services get the same values. */
const env = z
  .object({
    E2E_DATABASE_URL: z.string(),
    E2E_SECRET: z.string().min(16),
    YOKE_IDLE_TIMEOUT_SECONDS: seconds,
    YOKE_MAX_LIFETIME_SECONDS: seconds,
    YOKE_APPROVAL_TIMEOUT_SECONDS: seconds,
    YOKE_JOB_POLL_SECONDS: seconds,
    YOKE_CLOCK_INTERVAL_SECONDS: seconds,
    YOKE_RECONCILE_INTERVAL_SECONDS: seconds,
    YOKE_BOOT_TIMEOUT_SECONDS: seconds,
  })
  .parse(process.env);

export const DATABASE_URL = env.E2E_DATABASE_URL;
/** Every turn gets it as the variable E2E_SECRET. It must never be seen anywhere else. */
export const SECRET = env.E2E_SECRET;

export const IDLE = env.YOKE_IDLE_TIMEOUT_SECONDS;
export const LIFETIME = env.YOKE_MAX_LIFETIME_SECONDS;
export const APPROVAL_TIMEOUT = env.YOKE_APPROVAL_TIMEOUT_SECONDS;

/** For a busy machine: scheduling, transactions and process starts that all take longer than usual. */
const LOAD = 8;
/** For what needs no timer to come round. */
export const PROMPT = LOAD;
/** From posting a message to a running machine, when one has to be made. */
export const START = env.YOKE_BOOT_TIMEOUT_SECONDS + LOAD;
/** How late a clock may act: its interval, and the poll that finds its job if the wake-up is missed. */
export const CLOCK_DELAY = env.YOKE_CLOCK_INTERVAL_SECONDS + env.YOKE_JOB_POLL_SECONDS + LOAD;
/** The same for a machine to be gone, whose processes get 3 seconds to end by themselves. */
export const DESTROY_DELAY = CLOCK_DELAY + 3;

/** Waits until `check` returns something, asking again and again. */
export async function until<T>(
  what: string,
  limitSeconds: number,
  check: () => T | undefined | false | Promise<T | undefined | false>,
): Promise<T> {
  const deadline = performance.now() + limitSeconds * 1000;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (performance.now() > deadline) {
      throw new Error(`waited ${String(limitSeconds)} seconds in vain for ${what}`);
    }
    await sleep(100);
  }
}

export const waitUntil = (time: Date): Promise<void> => sleep(Math.max(0, time.getTime() - Date.now()));
export const plusSeconds = (time: Date, count: number): Date => new Date(time.getTime() + count * 1000);
