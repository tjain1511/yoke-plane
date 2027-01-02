import type { Activity } from '@yoke/contracts';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  toast,
} from '@yoke/ui';
import { MessageSquareQuote, Square } from 'lucide-react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { countKinds, isRunning } from './activities.ts';

/** What this person may do with what runs next to the agent. */
export interface ActivityControls {
  stop: (activity: Activity) => Promise<void>;
  /** All of them that can be stopped. Each of a turn of its own. */
  stopAll: (activities: readonly Activity[]) => Promise<void>;
  /** Writes to a subagent, and not to the main agent. */
  writeTo: (activity: Activity, text: string) => Promise<void>;
  /** Makes the next message be about it. */
  bringIn: (activity: Activity) => void;
}
/** Null: this person may not. */
export const ActivityControlsContext = createContext<ActivityControls | null>(null);
export const useActivityControls = () => useContext(ActivityControlsContext);

/** Runs something once at a time, and says so when it did not work. */
export function useAttempt(failure: string) {
  const [pending, setPending] = useState(false);
  const attempt = (work: () => Promise<void>, onDone?: () => void) => {
    setPending(true);
    work()
      .then(onDone, (error: unknown) => {
        toast({ variant: 'destructive', title: failure, description: errorMessage(error) });
      })
      .finally(() => {
        setPending(false);
      });
  };
  return { pending, attempt };
}

interface AskBeforeProps {
  /** The button that leads to the question. */
  children: ReactNode;
  title: string;
  description: ReactNode;
  action: string;
  /** The way back. */
  cancel?: string;
  onConfirm: () => void;
}

/** A question before something ends that cannot be had back. */
export function AskBefore({
  children,
  title,
  description,
  action,
  cancel = 'Keep running',
  onConfirm,
}: AskBeforeProps) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Nothing at all where the harness cannot stop this one without the turn. */
export function StopActivity({ activity, compact = false }: { activity: Activity; compact?: boolean }) {
  const controls = useActivityControls();
  const { pending, attempt } = useAttempt('It was not stopped');
  if (controls === null || !isRunning(activity) || !activity.stoppable) return null;
  const stop = () => {
    attempt(() => controls.stop(activity));
  };
  const isAgent = activity.kind === 'subagent';
  const button = (
    <Button
      size="sm"
      variant={compact ? 'ghost' : 'outline'}
      className="justify-self-start"
      aria-label={`Stop ${activity.title}`}
      loading={pending || activity.stopping}
      {...(!isAgent && { onClick: stop })}
    >
      {!pending && !activity.stopping && <Square aria-hidden />}
      Stop
    </Button>
  );
  // A command can be started again. What an agent has found out so far is gone.
  return isAgent ? (
    <AskBefore
      title="Stop this subagent?"
      description={
        <>
          “{activity.title}” ends now, and the main agent does not get its result. Files that it has changed
          stay as they are.
        </>
      }
      action="Stop it"
      onConfirm={stop}
    >
      {button}
    </AskBefore>
  ) : (
    button
  );
}

const canStop = (activity: Activity) => isRunning(activity) && activity.stoppable && !activity.stopping;

interface StopAllProps {
  activities: readonly Activity[];
  /** What else runs and ends with them. */
  others?: { count: number; stop: () => Promise<void> };
}

/** For more than one. The main agent goes on. */
export function StopAll({ activities, others }: StopAllProps) {
  const controls = useActivityControls();
  const { pending, attempt } = useAttempt('Not everything was stopped');
  const found = activities.filter(canStop);
  const left = others?.count ?? 0;
  if (controls === null || (found.length + left < 2 && !pending)) return null;
  const counts = [countKinds(found, ', '), ...(left > 0 ? [`${String(left)} left running`] : [])];
  return (
    <AskBefore
      title="Stop everything in the background?"
      description={`${counts.filter((text) => text !== '').join(', ')}. What they have not finished is lost. The main agent goes on.`}
      action="Stop all"
      onConfirm={() => {
        attempt(async () => {
          await Promise.all([found.length > 0 && controls.stopAll(found), left > 0 && others?.stop()]);
        });
      }}
    >
      <Button size="sm" variant="ghost" loading={pending}>
        {!pending && <Square aria-hidden />}
        Stop all
      </Button>
    </AskBefore>
  );
}

/** Gives the main agent what is known of it, together with the next message. */
export function BringIn({ activity }: { activity: Activity }) {
  const controls = useActivityControls();
  if (controls === null) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      title="Your next message is about it, and the main agent gets what it did"
      onClick={() => {
        controls.bringIn(activity);
      }}
    >
      <MessageSquareQuote aria-hidden />
      Bring into the conversation
    </Button>
  );
}
