import type { SessionEventEnvelope } from './events.ts';

type Folded = Pick<SessionEventEnvelope, 'seq' | 'event'>;

/**
 * Folds events that follow each other, oldest first: text that a turn streams without another event
 * in between becomes one `message.delta` in the place of its first piece. Of the outputs of an activity
 * only the last stays, in its own place, and the others do not separate text. The same holds for how far
 * an agent or the clone of a repository is. The rest stays as it is.
 *
 * The api folds what it stored and the browser folds what it receives, so both hold the same list.
 * Folding is safe to repeat: `fold([...fold(a), ...b])` equals `fold([...a, ...b])`.
 */
export function foldEvents<T extends Folded>(events: readonly T[]): T[] {
  const folded: T[] = [];
  let run: { first: T; turnId: string; texts: string[] } | undefined;
  const flush = () => {
    if (!run) return;
    const { first, turnId, texts } = run;
    folded.push(
      texts.length === 1
        ? first
        : { ...first, event: { v: 1, type: 'message.delta', turnId, text: texts.join('') } },
    );
    run = undefined;
  };
  for (const envelope of newestStates(events)) {
    const { event } = envelope;
    if (event.type !== 'message.delta') {
      flush();
      folded.push(envelope);
    } else if (run?.turnId === event.turnId) {
      run.texts.push(event.text);
    } else {
      flush();
      run = { first: envelope, turnId: event.turnId, texts: [event.text] };
    }
  }
  flush();
  return folded;
}

function newestStates<T extends Folded>(events: readonly T[]): readonly T[] {
  const newest = new Map<string, number>();
  const keyOf = ({ event }: T) =>
    event.type === 'activity.output' || event.type === 'activity.progress'
      ? `${event.type} ${event.turnId} ${event.activityId}`
      : event.type === 'repository.progress'
        ? event.repositoryId
        : undefined;
  for (const envelope of events) {
    const key = keyOf(envelope);
    if (key !== undefined) newest.set(key, envelope.seq);
  }
  if (newest.size === 0) return events;
  return events.filter((envelope) => {
    const key = keyOf(envelope);
    return key === undefined || newest.get(key) === envelope.seq;
  });
}
