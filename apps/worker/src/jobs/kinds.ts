import { enqueueJob, EVENT_DELIVERY_JOB, type TenantScope, type Trx } from '@yoke/db';
import { z } from 'zod';

/**
 * The controller's jobs.
 *
 * - `turn.dispatch`, key: turn ID. Also enqueued by `postMessage`. A retry after a boot timeout has
 *   the key `<turnId>:boot<n>`, so it is never mistaken for the original.
 * - `event.deliver`, key: delivery ID. Enqueued by `raiseEvent`, and run apart from the others.
 * - `vm.start_runtime`, key: ID of the token that the runtime connects with.
 * - `session.wake`, key: session ID with what is asked of which machine. Only enqueued by the api.
 * - `session.delete`, key: session ID. Enqueued by the api, and by the reconciler for one that was lost.
 * - The others, key: machine ID.
 */
export const JOB_PAYLOADS = {
  'turn.dispatch': z.object({
    sessionId: z.uuid(),
    turnId: z.uuid(),
    /** Which try at booting a machine for this turn this is. */
    bootAttempt: z.number().int().positive().default(1),
    /** The request that asked for the turn, for the logs. */
    requestId: z.uuid().optional(),
  }),
  /** A person wants the machine without sending a message. */
  'session.wake': z.object({
    sessionId: z.uuid(),
    /**
     * Null: only wake what is there. Otherwise a new machine may be made, as long as the newest one is not
     * newer than this generation. So the job makes one at most, however often it runs.
     */
    startAfter: z.number().int().nonnegative().nullable(),
    requestId: z.uuid().optional(),
  }),
  'session.delete': z.object({ sessionId: z.uuid() }),
  'vm.continue_provision': z.object({ machineId: z.uuid() }),
  /** Written together with the token, so that a start survives the worker that began it. */
  'vm.start_runtime': z.object({
    machineId: z.uuid(),
    /** The token itself is not here: the worker derives it from this ID. */
    tokenId: z.uuid(),
    bootAttempt: z.number().int().positive().default(1),
    /** The rest is for the logs. */
    sessionId: z.uuid(),
    turnId: z.uuid().optional(),
    requestId: z.uuid().optional(),
  }),
  'vm.boot_timeout': z.object({
    machineId: z.uuid(),
    bootAttempt: z.number().int().positive().default(1),
  }),
  /** For machines that live longer than the provider's own timer can be set to at once. */
  'vm.rearm_backstop': z.object({ machineId: z.uuid() }),
  /** Also enqueued by the api. The key ends in something new: one that runs may have read the old state. */
  'vm.networks': z.object({ machineId: z.uuid() }),
  /** `user`: the api has moved it to `pausing` already. */
  'vm.pause': z.object({ machineId: z.uuid(), reason: z.enum(['idle', 'user']).default('idle') }),
  /** `reason` is `user_ended`, `user_removed` or `moved` from the api, or a `DestroyReason`. */
  'vm.destroy': z.object({ machineId: z.uuid(), reason: z.string() }),
  [EVENT_DELIVERY_JOB]: z.object({ deliveryId: z.uuid() }),
} as const;

export type JobKind = keyof typeof JOB_PAYLOADS;
export type JobPayload<K extends JobKind> = z.output<(typeof JOB_PAYLOADS)[K]>;
type JobInput<K extends JobKind> = z.input<(typeof JOB_PAYLOADS)[K]>;

/** Adds a job unless an unfinished one has the same kind and key. */
export async function enqueue<K extends JobKind>(
  trx: Trx,
  tenant: TenantScope,
  job: { kind: K; key: string; payload: JobInput<K>; runAt: Date },
): Promise<void> {
  await enqueueJob(trx, tenant, job);
}
