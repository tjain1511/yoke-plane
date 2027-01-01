import type { Session } from '@yoke/contracts';
import { toast } from '@yoke/ui';
import { createContext, useContext, useEffect, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { usePauseMachine, useWakeMachine } from '../../api/queries.ts';
import { describeEnd } from '../../lib/end-reasons.ts';
import { canPause, type MachineNeed, needOf } from './machine-need.ts';

export interface MachinePower {
  session: Session;
  need: MachineNeed;
  /** Somebody asked on this page, and the machine has not moved yet. */
  asked: boolean;
  /** Why the last request on this page came to nothing. */
  problem: string | null;
  /** What became of the last machine, when that was not as it should be. */
  failure: string | null;
  /** Wakes or starts it. Where files went with the last one, it asks first. */
  turnOn: () => void;
  canPause: boolean;
  pause: () => void;
  /** The question is open whether a machine without the files of the last one will do. */
  confirming: boolean;
  confirm: () => void;
  cancel: () => void;
}

/** Null for people who may not send messages to the session. */
export const MachinePowerContext = createContext<MachinePower | null>(null);
export const useMachinePower = (): MachinePower | null => useContext(MachinePowerContext);

/** After this a request that nothing came of is not waited for any more. */
const PATIENCE_MS = 90_000;
const NOTHING_CAME = 'Nothing has happened yet. Try again, or send a message.';

/** The machine of the session on this page, to be woken, started and paused without a message. */
export function useOwnMachinePower(
  org: string,
  session: Session,
  onChanged: (session: Session) => void,
): MachinePower {
  const need = needOf(session);
  const generation = session.machine?.generation ?? 0;
  const { mutate: wake } = useWakeMachine(org);
  const { mutate: pause } = usePauseMachine(org);
  const [asked, setAsked] = useState<{ generation: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  // The machine moves, so the request did its work. What becomes of it is said by the machine itself.
  const moved = need === 'nothing' || need === 'patience' || need === null;
  if (asked && (moved || asked.generation !== generation)) setAsked(null);
  if (moved && problem !== null) setProblem(null);
  if (moved && confirming) setConfirming(false);

  useEffect(() => {
    if (!asked) return;
    const timer = setTimeout(() => {
      setAsked(null);
      setProblem(NOTHING_CAME);
    }, PATIENCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [asked]);

  const ask = (startNew: boolean) => {
    setConfirming(false);
    setProblem(null);
    setAsked({ generation });
    wake(
      { sessionId: session.id, startNew },
      {
        onError: (error) => {
          setAsked(null);
          // It went away in the meantime.
          if (hasCode(error, 'machine_gone')) setConfirming(true);
          else setProblem(errorMessage(error));
        },
      },
    );
  };
  const failure = session.machine?.failure ?? null;
  return {
    session,
    need,
    asked: asked !== null,
    problem,
    failure: need === 'start' && failure !== null ? (describeEnd(failure)?.label ?? null) : null,
    turnOn: () => {
      if (asked || (need !== 'wake' && need !== 'start')) return;
      // Without a machine before this one there are no files to lose.
      if (need === 'start' && session.machine !== null) setConfirming(true);
      else ask(need === 'start');
    },
    canPause: canPause(session),
    pause: () => {
      pause(session.id, {
        onSuccess: onChanged,
        onError: (error) => {
          toast({
            variant: 'destructive',
            title: 'The machine was not paused',
            description: errorMessage(error),
          });
        },
      });
    },
    confirming,
    confirm: () => {
      ask(true);
    },
    cancel: () => {
      setConfirming(false);
    },
  };
}
