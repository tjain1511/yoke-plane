import pg from 'pg';

export interface ListenerOptions {
  connectionString: string;
  applicationName: string;
  /** What to do with a notification, by channel. Must not throw. */
  channels: Readonly<Record<string, (payload: string) => void>>;
  /** After every connect. Notifications sent while disconnected are lost, so look for missed work. */
  onConnected: () => void;
  onError: (error: Error) => void;
  /** Pause before connecting again. */
  retryMs?: number;
}

export interface Listener {
  /** Resolves after the first successful connect. */
  ready: Promise<void>;
  close: () => Promise<void>;
}

/** Holds one connection that LISTENs, and replaces it whenever it drops. */
export function startListener(options: ListenerOptions): Listener {
  let client: pg.Client | undefined;
  let retry: NodeJS.Timeout | undefined;
  let closed = false;
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });

  const connect = (): void => {
    const current = new pg.Client({
      connectionString: options.connectionString,
      application_name: options.applicationName,
      connectionTimeoutMillis: 5_000,
      keepAlive: true,
    });
    client = current;
    let dropped = false;
    const drop = (error?: Error): void => {
      if (dropped || closed) return;
      dropped = true;
      options.onError(error ?? new Error('listener connection ended'));
      current.end().catch(() => undefined);
      retry = setTimeout(connect, options.retryMs ?? 1_000);
    };
    current.on('error', drop);
    current.on('end', () => {
      drop();
    });
    current.on('notification', ({ channel, payload }) => {
      options.channels[channel]?.(payload ?? '');
    });
    void (async () => {
      try {
        await current.connect();
        for (const channel of Object.keys(options.channels)) {
          await current.query(`LISTEN ${current.escapeIdentifier(channel)}`);
        }
        markReady();
        options.onConnected();
      } catch (error) {
        drop(error instanceof Error ? error : new Error('listener failed', { cause: error }));
      }
    })();
  };
  connect();

  return {
    ready,
    close: async () => {
      closed = true;
      clearTimeout(retry);
      await client?.end().catch(() => undefined);
    },
  };
}
