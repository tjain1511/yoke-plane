import { SessionEventEnvelope } from '@yoke/contracts';

/** The events this version understands. One it does not know must not cost the rest. */
export const readableEvents = (items: unknown): SessionEventEnvelope[] =>
  Array.isArray(items)
    ? items.flatMap((item) => {
        const envelope = SessionEventEnvelope.safeParse(item);
        return envelope.success ? envelope.data : [];
      })
    : [];

/** The others that name a turn may come after its end, such as what it left in the repository. */
const DURING_A_TURN = /^(turn\.started|message\.|tool\.|approval\.|activity\.|agent\.)/;
const END_OF_A_TURN = /^turn\.(completed|failed|interrupted|joined)$/;

const turnOf = ({ event }: SessionEventEnvelope) =>
  event.type === 'message.created' ? event.message.turnId : 'turnId' in event ? event.turnId : null;

/** The first turn that is not over, by the latest events of a session, oldest first. */
export function openTurn(events: readonly SessionEventEnvelope[]): string | undefined {
  const ended = new Set(events.filter(({ event }) => END_OF_A_TURN.test(event.type)).map(turnOf));
  const open = events.find(
    (item) => DURING_A_TURN.test(item.event.type) && turnOf(item) && !ended.has(turnOf(item)),
  );
  return (open && turnOf(open)) ?? undefined;
}
