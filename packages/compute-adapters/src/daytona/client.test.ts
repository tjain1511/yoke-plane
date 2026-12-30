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
});
