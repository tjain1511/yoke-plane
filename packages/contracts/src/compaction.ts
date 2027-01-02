import { z } from 'zod';

/** The command that shortens what the agent has in mind of a conversation. */
export const COMPACT_COMMAND = '/compact';

/** What a harness can do when a person asks for it. Each does it by itself when its context is full. */
export const CompactionSupport = z.object({
  /** It has a documented way to do it on request. */
  manual: z.boolean(),
  /** It can be told what the summary should keep. */
  instructions: z.boolean(),
});
export type CompactionSupport = z.infer<typeof CompactionSupport>;

/** The most of a summary that is kept. */
export const COMPACTION_SUMMARY_CHARS = 40_000;
const Tokens = z.number().int().nonnegative().nullable();

/** The harness replaced the older part of the conversation, for the agent, by a summary. */
export const Compaction = z.object({
  trigger: z.enum(['manual', 'auto']),
  /** What the agent knows of the older part from now on. Null when the harness does not give it. */
  summary: z.string().max(COMPACTION_SUMMARY_CHARS).nullable(),
  /** What the agent had to read before and after. Null when the harness does not say. */
  tokensBefore: Tokens,
  tokensAfter: Tokens,
});
export type Compaction = z.infer<typeof Compaction>;

/** What to keep, when the message is the command and nothing else. Undefined for every other message. */
export function compactCommand(text: string): { instructions: string } | undefined {
  const [found, instructions = ''] = /^\/compact(?:\s+([\s\S]*))?$/.exec(text.trim()) ?? [];
  return found === undefined ? undefined : { instructions };
}
