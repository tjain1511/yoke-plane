import type { Activity } from '@yoke/contracts';
import { Button, toast } from '@yoke/ui';
import { Square } from 'lucide-react';
import { createContext, useContext, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';

/** Stops one activity. Null: this person may not. */
export type StopOne = ((activity: Activity) => Promise<void>) | null;
export const StopActivityContext = createContext<StopOne>(null);

/** Nothing at all where the harness cannot stop this one without the turn. */
export function StopActivity({ activity, compact = false }: { activity: Activity; compact?: boolean }) {
  const stop = useContext(StopActivityContext);
  const [sending, setSending] = useState(false);
  if (stop === null || activity.status !== 'running' || !activity.stoppable) return null;
  return (
    <Button
      size="sm"
      variant={compact ? 'ghost' : 'outline'}
      className="justify-self-start"
      aria-label={`Stop ${activity.title}`}
      loading={sending || activity.stopping}
      onClick={() => {
        setSending(true);
        stop(activity)
          .catch((error: unknown) => {
            toast({ variant: 'destructive', title: 'It was not stopped', description: errorMessage(error) });
          })
          .finally(() => {
            setSending(false);
          });
      }}
    >
      {!sending && !activity.stopping && <Square aria-hidden />}
      Stop
    </Button>
  );
}
