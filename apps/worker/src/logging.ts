import { AsyncLocalStorage } from 'node:async_hooks';
import { type DestinationStream, type Logger, pino } from 'pino';

const context = new AsyncLocalStorage<object>();

/** Everything that `work` logs, however deep, also has these fields. */
export const inLogContext = <T>(fields: object, work: () => Promise<T>): Promise<T> =>
  context.run(fields, work);

export function createLogger(level: string, destination?: DestinationStream): Logger {
  const options = { level, base: { service: 'worker' }, mixin: () => ({ ...context.getStore() }) };
  return destination ? pino(options, destination) : pino(options);
}
