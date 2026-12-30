/**
 * What goes wrong with one call:
 * - `fail`: nothing happens, and the caller sees `error`.
 * - `lose-answer`: it takes effect, and the caller sees `error`.
 * - `hang`: no answer comes, before or after it took effect. Ends with `releaseAll`.
 * - `duplicate`: it happens twice, as when a proxy repeats a request, and the caller sees the second.
 * - `ignore`: nothing happens, and the caller sees `undefined` as if it had. For calls without a result.
 */
export type Fault =
  | { kind: 'fail' | 'lose-answer'; error: () => Error }
  | { kind: 'hang'; effect: boolean }
  | { kind: 'duplicate' | 'ignore' };

type MethodName<T> = {
  [K in keyof T]-?: T[K] extends (...args: never[]) => Promise<unknown> | AsyncIterable<unknown> ? K : never;
}[keyof T] &
  string;

export interface FaultInjector<T> {
  /** Use this in place of the target. */
  proxy: T;
  /** Every call in order, also those that failed. */
  calls: MethodName<T>[];
  count: (method: MethodName<T>) => number;
  /** The next call of `method` meets this fault, or the one after `skip` others. */
  inject: (method: MethodName<T>, fault: Fault, skip?: number) => void;
  /** Faults that nothing has met yet. */
  pending: () => number;
  /** Calls that hang now. */
  hanging: () => number;
  /** Resolves once this many calls hang. */
  waitForHang: (calls?: number) => Promise<void>;
  /** Lets hanging calls fail, as when a connection breaks at last. Returns how many there were. */
  releaseAll: () => number;
}

/**
 * Wraps an object whose methods talk to something that can fail, and makes chosen calls fail. Methods
 * that return an async iterable are named in `streams`; their faults happen before the first item.
 */
export function injectFaults<T extends object>(
  target: T,
  { streams = [] }: { streams?: readonly MethodName<T>[] } = {},
): FaultInjector<T> {
  const calls: MethodName<T>[] = [];
  const planned: { method: string; fault: Fault; skip: number }[] = [];
  const hanging = new Set<() => void>();
  const waiting = new Set<() => void>();

  const next = (method: string): Fault | undefined => {
    const index = planned.findIndex((plan) => plan.method === method);
    const plan = planned[index];
    if (!plan) return undefined;
    if (plan.skip > 0) {
      plan.skip--;
      return undefined;
    }
    planned.splice(index, 1);
    return plan.fault;
  };
  const hang = () =>
    new Promise<never>((_resolve, reject) => {
      const release = () => {
        hanging.delete(release);
        reject(new Error('the connection broke at last'));
      };
      hanging.add(release);
      for (const check of waiting) check();
    });

  const perform = async (method: string, effect: () => Promise<unknown>): Promise<unknown> => {
    const fault = next(method);
    if (fault?.kind === 'fail') throw fault.error();
    if (fault?.kind === 'hang' && !fault.effect) return hang();
    if (fault?.kind === 'ignore') return undefined;
    if (fault?.kind === 'duplicate') await effect();
    const result = await effect();
    if (fault?.kind === 'lose-answer') throw fault.error();
    if (fault?.kind === 'hang') return hang();
    return result;
  };

  const proxy = new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== 'function' || typeof property !== 'string') return value;
      const method = property as MethodName<T>;
      const act = (args: unknown[]): unknown => Reflect.apply(value, object, args);
      if (streams.includes(method)) {
        return async function* (...args: unknown[]) {
          calls.push(method);
          await perform(method, () => Promise.resolve());
          yield* act(args) as AsyncIterable<unknown>;
        };
      }
      return (...args: unknown[]) => {
        calls.push(method);
        return perform(method, () => Promise.resolve(act(args)));
      };
    },
  });

  return {
    proxy,
    calls,
    count: (method) => calls.filter((call) => call === method).length,
    inject: (method, fault, skip = 0) => {
      planned.push({ method, fault, skip });
    },
    pending: () => planned.length,
    hanging: () => hanging.size,
    waitForHang: (wanted = 1) =>
      new Promise((resolve) => {
        const check = () => {
          if (hanging.size < wanted) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      }),
    releaseAll: () => {
      const { size } = hanging;
      for (const release of [...hanging]) release();
      return size;
    },
  };
}
