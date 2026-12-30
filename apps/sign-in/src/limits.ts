import type { HarnessKind, PlanLimits } from '@yoke/contracts';
import { getHarnessAdapter, LimitsUnavailableError } from '@yoke/harness-adapters';
import { makeHome, wipe } from './home.ts';

/** Each is a program of the vendor. The api asks once a minute at most for an account. */
const MAX_RUNNING = 4;

export interface LimitReadsOptions {
  commands?: Partial<Record<HarnessKind, readonly string[]>>;
  directory?: string;
}

/** Runs the vendors' own programs to read the limits of a plan. The login is in memory while one runs. */
export class LimitReads {
  readonly #options: LimitReadsOptions;
  #running = 0;

  constructor(options: LimitReadsOptions = {}) {
    this.#options = options;
  }

  async read(harness: HarnessKind, login: string): Promise<PlanLimits> {
    const adapter = getHarnessAdapter(harness);
    if (!adapter.readLimitsWithCli) {
      throw new LimitsUnavailableError('unavailable', `no program reads the limits of ${harness}`);
    }
    if (this.#running >= MAX_RUNNING) {
      throw new LimitsUnavailableError('unavailable', 'too many are asking at the moment');
    }
    this.#running += 1;
    try {
      const { directory, commands } = this.#options;
      const home = await makeHome(directory);
      try {
        return await adapter.readLimitsWithCli(login, { home, command: commands?.[harness] });
      } finally {
        await wipe(home);
      }
    } finally {
      this.#running -= 1;
    }
  }
}
