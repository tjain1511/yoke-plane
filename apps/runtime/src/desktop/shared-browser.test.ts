import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { SharedBrowser } from './shared-browser.ts';

const PERSON = {};
const OTHER = {};

describe('the browser that the agent and people share', () => {
  it('lets commands wait while a person has it, and go on when all gave it back', async () => {
    const shared = new SharedBrowser(5_000);
    expect(await shared.free()).toBe('free');
    shared.take(PERSON);
    shared.take(OTHER);
    let turnout = '';
    const waiting = shared.free().then((answer) => (turnout = answer));
    shared.handBack(PERSON);
    await sleep(20);
    expect([turnout, shared.state.held]).toEqual(['', true]);
    // Their connection broke.
    shared.leave(OTHER);
    await waiting;
    expect([turnout, shared.state.held]).toEqual(['free', false]);
  });

  it('sends a command away in time that waited for nothing', async () => {
    const shared = new SharedBrowser(20);
    shared.take(PERSON);
    expect(await shared.free()).toBe('held');
  });

  it('asks for a person once, and hears of it also when it was not listening', async () => {
    const shared = new SharedBrowser(20);
    let changes = 0;
    shared.onChange(() => (changes += 1));
    expect(await shared.ask(' Sign in ')).toBe('held');
    const first = shared.state.asked;
    expect(first?.text).toBe('Sign in');
    expect(await shared.ask('Sign in')).toBe('held');
    expect(shared.state.asked).toEqual(first);
    expect(changes).toBe(1);
    shared.take(PERSON);
    shared.handBack(PERSON);
    expect(shared.state).toMatchObject({ held: false, asked: null });
    expect(await shared.ask('Sign in')).toBe('free');
    // Another time is another request.
    expect(await shared.ask('Sign in')).toBe('held');
    expect(shared.state.asked?.id).not.toBe(first?.id);
  });

  it('is done by who never took it, and not by who only leaves', async () => {
    const shared = new SharedBrowser(5_000);
    const asking = shared.ask('Enter the code');
    shared.leave(PERSON);
    expect(shared.state.asked).not.toBeNull();
    shared.handBack(PERSON);
    expect(await asking).toBe('free');
  });

  it('forgets what was asked with the end of the turn', async () => {
    const shared = new SharedBrowser(20);
    await shared.ask('Sign in');
    shared.forget();
    expect(shared.state.asked).toBeNull();
  });

  it('says that the agent uses it, until a person takes it or the turn ends', () => {
    const shared = new SharedBrowser(20);
    let changes = 0;
    shared.onChange(() => (changes += 1));
    expect([shared.drive(), shared.drive()]).toEqual([true, true]);
    expect([shared.state.driving, changes]).toEqual([true, 1]);
    shared.take(PERSON);
    expect([shared.drive(), shared.state.driving]).toEqual([false, false]);
    shared.handBack(PERSON);
    expect(shared.state.driving).toBe(false);
    shared.drive();
    shared.forget();
    expect(shared.state.driving).toBe(false);
  });

  it('keeps the host of a link only, because the rest can be a secret', () => {
    const shared = new SharedBrowser();
    shared.opened('https://example.test/login?code=secret');
    expect(shared.state.opened?.site).toBe('example.test');
    expect(JSON.stringify(shared.state)).not.toContain('secret');
    shared.opened('no address');
    expect(shared.state.opened?.site).toBe('');
  });
});
