import { expect, it } from 'vitest';
import { injectFaults } from './faults.ts';

/** Something with state and a private field, which a proxy must not break. */
class Counter {
  #value = 0;
  readonly kind = 'counter';
  add(by: number): Promise<number> {
    this.#value += by;
    return Promise.resolve(this.#value);
  }
  async *list(): AsyncGenerator<number> {
    await Promise.resolve();
    for (let i = 0; i < this.#value; i++) yield i;
  }
}
const setup = () => {
  const target = new Counter();
  return { target, ...injectFaults<Counter>(target, { streams: ['list'] }) };
};
const boom = () => new Error('boom');
const all = async (counter: Counter) => {
  const items: number[] = [];
  for await (const item of counter.list()) items.push(item);
  return items;
};

it('passes calls on and counts them', async () => {
  const { proxy, count, calls } = setup();
  expect(proxy.kind).toBe('counter');
  expect(await proxy.add(2)).toBe(2);
  expect(await all(proxy)).toEqual([0, 1]);
  expect([count('add'), calls]).toEqual([1, ['add', 'list']]);
});

it('fails before or after the effect, at the chosen call', async () => {
  const { proxy, inject, pending } = setup();
  inject('add', { kind: 'fail', error: boom }, 1);
  inject('list', { kind: 'fail', error: boom });
  expect(await proxy.add(1)).toBe(1);
  await expect(proxy.add(1)).rejects.toThrow('boom');
  await expect(all(proxy)).rejects.toThrow('boom');
  inject('add', { kind: 'lose-answer', error: boom });
  await expect(proxy.add(1)).rejects.toThrow('boom');
  expect(await proxy.add(1)).toBe(3);
  expect(pending()).toBe(0);
});

it('does a call twice, or not at all', async () => {
  const { proxy, inject } = setup();
  inject('add', { kind: 'duplicate' });
  expect(await proxy.add(1)).toBe(2);
  inject('add', { kind: 'ignore' });
  expect(await proxy.add(1)).toBeUndefined();
  expect(await proxy.add(0)).toBe(2);
});

it('hangs until it is released', async () => {
  const { target, proxy, inject, waitForHang, hanging, releaseAll } = setup();
  inject('add', { kind: 'hang', effect: false });
  inject('add', { kind: 'hang', effect: true });
  const calls = Promise.allSettled([proxy.add(1), proxy.add(10)]);
  await waitForHang(2);
  expect(hanging()).toBe(2);
  expect(await target.add(0)).toBe(10);
  expect(releaseAll()).toBe(2);
  expect((await calls).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
});
