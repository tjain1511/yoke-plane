import pg from 'pg';
import { JOBS_CHANNEL } from './repositories/jobs.ts';

export interface JobListenerOptions {
  connectionString: string;
  applicationName: string;
  /** Something may be due. Also called after every reconnect, for what was missed meanwhile. */
  onJob: () => void;
  onError: (error: unknown) => void;
  retryMs?: number;
}

/**
 * Listens for new jobs on a connection of its own and reconnects when it drops. Notifications only
 * save waiting for the next poll, so a gap loses nothing. Returns a function that stops listening.
 */
export function listenForJobs(options: JobListenerOptions): () => Promise<void> {
  let client: pg.Client | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  // A function, because the value changes while `connect` waits.
  const isStopped = () => stopped;

  const connect = async (): Promise<void> => {
    const next = new pg.Client({
      connectionString: options.connectionString,
      application_name: options.applicationName,
      connectionTimeoutMillis: 3_000,
      keepAlive: true,
    });
    client = next;
    let lost = false;
    const reconnect = (error: unknown) => {
      if (lost || isStopped()) return;
      lost = true;
      options.onError(error);
      next.end().catch(() => undefined);
      timer = setTimeout(() => {
        current = connect();
      }, options.retryMs ?? 2_000);
    };
    next.on('error', reconnect);
    next.on('end', () => {
      reconnect(new Error('the connection for job notifications closed'));
    });
    next.on('notification', () => {
      options.onJob();
    });
    try {
      await next.connect();
      await next.query(`LISTEN ${JOBS_CHANNEL}`);
      options.onJob();
    } catch (error) {
      reconnect(error);
    }
  };
  let current = connect();

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await current;
    await client?.end().catch(() => undefined);
  };
}
