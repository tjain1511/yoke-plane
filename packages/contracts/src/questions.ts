import { z } from 'zod';

/** One question of an agent to a person, with answers to choose from. The person can always write another. */
export const AgentQuestion = z.object({
  /** Unique among those that are asked together. */
  id: z.string().min(1).max(200),
  /** A word or two about what it is about. */
  header: z.string().max(200).nullable(),
  question: z.string().max(4_000),
  options: z
    .array(z.object({ label: z.string().max(1_000), description: z.string().max(4_000).nullable() }))
    .max(50),
  /** Several of them can be chosen. */
  multiple: z.boolean(),
});
export type AgentQuestion = z.infer<typeof AgentQuestion>;

export const AgentQuestions = z.array(AgentQuestion).min(1).max(20);

/** What was chosen or written, by the ID of the question. One without an entry was left out. */
export const AgentAnswers = z.record(z.string().max(200), z.array(z.string().min(1).max(4_000)).max(50));
export type AgentAnswers = z.infer<typeof AgentAnswers>;
