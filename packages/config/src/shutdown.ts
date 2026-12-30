interface ShutdownLog {
  info(message: string): void;
  error(details: object, message: string): void;
}

/**
 * Runs `close` once on SIGTERM or SIGINT, then exits. The limit stays below the 10 seconds that
 * container engines wait before killing the process.
 */
export function closeOnSignal(close: () => Promise<void>, log: ShutdownLog, limitMs = 8_000): void {
  let closing = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (closing) return;
    closing = true;
    log.info(`${signal} received, shutting down`);
    setTimeout(() => {
      log.error({ limitMs }, 'shutdown timed out');
      process.exit(1);
    }, limitMs).unref();
    close().then(
      () => process.exit(0),
      (error: unknown) => {
        log.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
