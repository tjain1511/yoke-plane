import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComputeRejectedError } from '../errors.ts';
import { DaytonaClient } from './client.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DaytonaClient', () => {
  it('sends the key to no address without TLS', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    const client = new DaytonaClient({
      baseUrl: 'https://api.example.test',
      apiKey: 'synthetic-key',
      timeoutMs: 100,
      retryDelayMs: 1,
    });
    await expect(client.call('GET', 'http://toolbox.example.test/x')).rejects.toThrow(ComputeRejectedError);
    expect(send).not.toHaveBeenCalled();
  });

  it('shows no part of a key that the end of a long message cuts', async () => {
    const apiKey = 'synthetic-key-0001';
    const message = `${'x'.repeat(490)}${apiKey}`;
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ message }, { status: 400 })));
    const client = new DaytonaClient({
      ...{ baseUrl: 'https://api.example.test', apiKey, timeoutMs: 100, retryDelayMs: 1 },
    });
    const error: unknown = await client.call('GET', '/sandbox').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect((error as Error).message).toMatch(/x\[redacted\]?\)$/);
  });
});
