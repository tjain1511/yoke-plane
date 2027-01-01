import { type Activity, ActivityOutput, BackgroundProcess, page } from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const Ignored = z.unknown();
const id = encodeURIComponent;
const session = (org: string, sessionId: string) => `/api/v1/orgs/${id(org)}/sessions/${id(sessionId)}`;

/** What runs on the machine of a session next to its agent. Part of the client in `client.ts`. */
export function backgroundApi(send: Send) {
  return {
    processes: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', `${session(org, sessionId)}/processes`, { schema: page(BackgroundProcess), signal }),
    stopProcess: (org: string, sessionId: string, processId: string) =>
      send('POST', `${session(org, sessionId)}/processes/${id(processId)}/stop`, { schema: Ignored }),
    /** The end of what a command has written, at most that many bytes of it. */
    activityOutput: (
      org: string,
      sessionId: string,
      { turnId, id: activityId }: Pick<Activity, 'turnId' | 'id'>,
      { bytes, signal }: { bytes: number; signal?: AbortSignal },
    ) =>
      send(
        'GET',
        `${session(org, sessionId)}/turns/${id(turnId)}/activities/${id(activityId)}/output?bytes=${String(bytes)}`,
        { schema: ActivityOutput, signal },
      ),
  };
}
