import { SessionEventEnvelope } from '@yoke/contracts';

/** The events this version understands. One it does not know must not cost the rest. */
export const readableEvents = (items: unknown): SessionEventEnvelope[] =>
  Array.isArray(items)
    ? items.flatMap((item) => {
        const envelope = SessionEventEnvelope.safeParse(item);
        return envelope.success ? envelope.data : [];
      })
    : [];
