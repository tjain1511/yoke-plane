import { pino, type Logger } from 'pino';
import type { Redactor } from './redactor.ts';

/** Every line passes the redactor after serialization, so error messages and stacks are covered. */
export function createLogger(
  level: string,
  redactor: Redactor,
  write: (line: string) => void = (line) => process.stdout.write(line),
): Logger {
  return pino(
    { level, base: { service: 'runtime' } },
    {
      write: (line: string) => {
        write(redactor.text(line));
      },
    },
  );
}
