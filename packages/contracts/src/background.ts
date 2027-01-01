import { z } from 'zod';
import { AccessPort } from './access.ts';
import { ActivityId } from './activities.ts';
import { Id, Timestamp } from './common.ts';

/** From which `WORKSPACE_VERSION` on a runtime answers the questions in this file. */
export const BACKGROUND_SINCE = 2;
/** The most of an output that travels in one answer. */
export const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_PROCESSES = 50;

/** Names one process for good: its number is used again, together with when it began it is not. */
export const ProcessId = z.string().regex(/^\d{1,10}-\d{1,20}$/);

/**
 * Something that a harness started on the machine and that still runs, as the machine itself sees it. The
 * harness may have forgotten it: a server that an agent left behind is one too.
 */
export const MachineProcess = z.object({
  id: ProcessId,
  command: z.string().max(2_000),
  /** Null: not known. */
  cwd: z.string().max(1_000).nullable(),
  startedAt: Timestamp,
  /** Of one core, with everything that it started. */
  cpuPercent: z.number().nonnegative(),
  memoryBytes: z.number().int().nonnegative(),
  /** Where it waits for connections. */
  ports: z.array(AccessPort).max(50),
  /** It hangs on a harness that runs now: a step of an agent, a helper of the harness, or an activity. */
  attached: z.boolean().optional(),
});
export type MachineProcess = z.infer<typeof MachineProcess>;

export const ActivityOutput = z.object({
  /** The end of it. Without the secrets of the turn. */
  text: z.string(),
  /** How much there is. More than in `text` when it was cut. */
  bytes: z.number().int().nonnegative(),
});
export type ActivityOutput = z.infer<typeof ActivityOutput>;

/** What the machine is asked about its background work. Clients have routes of their own for each. */
export const BackgroundTask = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('processes') }),
  /** Only while the turn of the activity goes on. */
  z.strictObject({
    kind: z.literal('activity_output'),
    turnId: Id,
    activityId: ActivityId,
    maxBytes: z.number().int().positive().max(MAX_OUTPUT_BYTES),
  }),
  z.strictObject({ kind: z.literal('end_process'), processId: ProcessId }),
]);
export type BackgroundTask = z.infer<typeof BackgroundTask>;

export const BackgroundAnswer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('processes'), processes: z.array(MachineProcess).max(MAX_PROCESSES) }),
  ActivityOutput.extend({ kind: z.literal('activity_output') }),
  z.object({ kind: z.literal('end_process') }),
]);
export type BackgroundAnswer = z.infer<typeof BackgroundAnswer>;
export type BackgroundAnswerOf<Kind extends BackgroundTask['kind']> = Extract<
  BackgroundAnswer,
  { kind: Kind }
>;

/** As clients see it. */
export const BackgroundProcess = MachineProcess.omit({ attached: true }).extend({
  /** The activity that it is, when its harness told about it. Null: nobody but the machine knows of it. */
  activity: z.object({ turnId: Id, id: ActivityId }).nullable(),
});
export type BackgroundProcess = z.infer<typeof BackgroundProcess>;

export const ActivityOutputQuery = z.object({
  bytes: z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_OUTPUT_BYTES)
    .default(64 * 1024),
});
