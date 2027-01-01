import {
  ACTIVITY_OUTPUT_CHARS,
  type ActivityHarnessEvent,
  type ActivityOutput,
  type ActivityProgress,
  type ActivityStart,
} from '@yoke/contracts';
import type { ActivityRequests } from '../control.ts';
import type { OutputReader } from './file-tail.ts';
import type { Outcome, TurnOutput } from './turn-output.ts';

type Ended = Extract<ActivityHarnessEvent, { type: 'activity.ended' }>;
export type ActivityEnd = Pick<Ended, 'status' | 'ending' | 'exitCode' | 'result'>;

export interface RunningActivitiesOptions {
  /** How long commands may keep the turn open once nothing else runs. */
  limitMs: number;
  /** How long the main agent may take to go on about something that ended. */
  followUpMs: number;
  /** The least time between two reports of a command's output. */
  outputMs: number;
}

interface Running {
  start: ActivityStart;
  stop: (() => void) | undefined;
  tail: Tail | undefined;
  progress: Progress | undefined;
}

const LONGEST_OUTPUT_MS = 15_000;
/** Between two reports of how far an agent is. */
const PROGRESS_MS = 5_000;
/** More than is shown, so that a secret at the cut is still whole when it is looked for. */
const MARGIN_BYTES = 28 * 1024;

/**
 * What runs next to the main agent of one turn, and when the turn is over. The main agent can answer
 * while subagents and commands go on; the turn, and with it the CLI, then stays until they are done.
 */
export class RunningActivities implements ActivityRequests {
  readonly #output: TurnOutput;
  readonly #finish: (outcome: Outcome) => void;
  readonly #options: RunningActivitiesOptions;
  readonly #running = new Map<string, Running>();
  /** What can be read, also of those that ended: until the turn does. */
  readonly #readers = new Map<string, OutputReader>();
  /** What an agent will go on about by itself. */
  readonly #expected = new Set<string>();
  /** Set while the main agent has nothing to do. */
  #answer: Outcome | undefined;
  #finishSoon = false;
  #followUpTimer: NodeJS.Timeout | undefined;
  #limitTimer: NodeJS.Timeout | undefined;

  constructor(output: TurnOutput, finish: (outcome: Outcome) => void, options: RunningActivitiesOptions) {
    this.#output = output;
    this.#finish = finish;
    this.#options = options;
  }

  get any(): boolean {
    return this.#running.size > 0;
  }

  has(id: string): boolean {
    return this.#running.has(id);
  }

  /** `stop` asks the harness to stop this one. Without it nobody can. */
  started(start: Omit<ActivityStart, 'stoppable'>, stop?: () => void): void {
    if (this.#running.has(start.id)) return;
    const activity = { ...start, stoppable: stop !== undefined };
    this.#running.set(start.id, { start: activity, stop, tail: undefined, progress: undefined });
    this.#output.activityStarted(activity);
    this.#review();
  }

  /** Reports the newest output of a command from now on. */
  reportOutput(id: string, read: OutputReader): void {
    const running = this.#running.get(id);
    if (!running || running.tail) return;
    this.#readers.set(id, read);
    running.tail = new Tail(this.#options.outputMs, () => {
      this.#output.activityOutput(id, read(ACTIVITY_OUTPUT_CHARS + MARGIN_BYTES).text);
    });
  }

  readOutput(id: string, maxBytes: number): ActivityOutput | undefined {
    const output = this.#readers.get(id)?.(maxBytes + MARGIN_BYTES);
    return output && { ...output, text: this.#output.safeTail(output.text, maxBytes) };
  }

  /** How far an agent is. May be called as often as its harness says something. */
  progress(id: string, now: ActivityProgress): void {
    const running = this.#running.get(id);
    if (!running) return;
    running.progress ??= new Progress((progress) => {
      this.#output.activityProgress(id, progress);
    });
    running.progress.add(now);
  }

  ended(id: string, end: ActivityEnd): void {
    const running = this.#running.get(id);
    if (!running) return;
    running.tail?.close();
    running.progress?.close();
    this.#running.delete(id);
    this.#output.activityEnded(id, end);
    this.#review();
  }

  /** An agent will go on by itself, because something that it started has ended. Say it before `ended`. */
  expectFollowUp(key: string): void {
    this.#expected.add(key);
  }
  followedUp(key: string): void {
    this.#expected.delete(key);
  }

  /** The main agent is done for now, or a person stopped it. Ends the turn, unless something still runs. */
  answered(outcome: Outcome): void {
    this.#answer = outcome;
    this.#review();
  }

  /** The main agent goes on. */
  working(): void {
    if (!this.#answer) return;
    this.#answer = undefined;
    this.#clearTimers();
    this.#output.state('working');
  }

  stopActivity(id: string): void {
    this.#running.get(id)?.stop?.();
  }

  /** Somebody waits for the turn to end: do not wait for commands. */
  finishSoon(): void {
    this.#finishSoon = true;
    this.#review();
  }

  close(): void {
    this.#clearTimers();
    for (const { tail, progress } of this.#running.values()) {
      tail?.close(false);
      progress?.close(false);
    }
    this.#running.clear();
    this.#readers.clear();
  }

  #clearTimers(): void {
    clearTimeout(this.#followUpTimer);
    this.#followUpTimer = undefined;
    clearTimeout(this.#limitTimer);
    this.#limitTimer = undefined;
  }

  #review(): void {
    const outcome = this.#answer;
    if (!outcome) return;
    const running = [...this.#running.values()];
    if (running.length === 0 && this.#expected.size === 0) {
      this.#finish(outcome);
      return;
    }
    if (this.#expected.size === 0) {
      clearTimeout(this.#followUpTimer);
      this.#followUpTimer = undefined;
    } else {
      // In case it heard of it in another way, and says nothing.
      this.#followUpTimer ??= setTimeout(() => {
        this.#expected.clear();
        this.#review();
      }, this.#options.followUpMs);
    }
    this.#output.answer(outcome.ok ? outcome.finalText : undefined);
    const idle = this.#expected.size === 0 && running.every(({ start }) => start.kind !== 'subagent');
    if (idle && this.#finishSoon) {
      this.#endAll('next_message', outcome);
      return;
    }
    if (!idle) {
      clearTimeout(this.#limitTimer);
      this.#limitTimer = undefined;
    } else {
      this.#limitTimer ??= setTimeout(() => {
        this.#endAll('time_limit', outcome);
      }, this.#options.limitMs);
    }
    this.#output.state('waiting', !outcome.ok);
  }

  #endAll(ending: 'next_message' | 'time_limit', outcome: Outcome): void {
    for (const [id, { stop, tail, progress }] of this.#running) {
      stop?.();
      tail?.close();
      progress?.close();
      this.#output.activityEnded(id, { status: 'cancelled', ending, exitCode: null, result: null });
    }
    this.#running.clear();
    this.#finish(outcome);
  }
}

/** Reports the first change at once, and then the newest one now and then. */
class Progress {
  readonly #report: (progress: ActivityProgress) => void;
  #known: ActivityProgress = {};
  #reported = '{}';
  #timer: NodeJS.Timeout | undefined;

  constructor(report: (progress: ActivityProgress) => void) {
    this.#report = report;
  }

  add(now: ActivityProgress): void {
    this.#known = { ...this.#known, ...now };
    if (this.#timer === undefined) this.#say();
  }

  #say(): void {
    this.#timer = undefined;
    const text = JSON.stringify(this.#known);
    if (text === this.#reported) return;
    this.#reported = text;
    this.#report(this.#known);
    this.#timer = setTimeout(() => {
      this.#say();
    }, PROGRESS_MS);
  }

  close(report = true): void {
    clearTimeout(this.#timer);
    if (report) this.#say();
    clearTimeout(this.#timer);
  }
}

/** Reports often at first, and less often the longer a command runs. */
class Tail {
  readonly #report: () => void;
  readonly #startedAt = performance.now();
  readonly #leastMs: number;
  #timer: NodeJS.Timeout | undefined;

  constructor(leastMs: number, report: () => void) {
    this.#leastMs = leastMs;
    this.#report = report;
    this.#schedule();
  }

  #schedule(): void {
    const elapsed = performance.now() - this.#startedAt;
    const ms = Math.min(Math.max(elapsed / 20, this.#leastMs), Math.max(LONGEST_OUTPUT_MS, this.#leastMs));
    this.#timer = setTimeout(() => {
      this.#report();
      this.#schedule();
    }, ms);
  }

  close(report = true): void {
    clearTimeout(this.#timer);
    if (report) this.#report();
  }
}
