import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ComputeRejectedError } from '../errors.ts';
import { RailwayClient } from './client.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RailwayClient', () => {
  it.each([
    ['a refusal', 200, 500],
    ['an HTTP error', 400, 300],
  ])('shows no part of a token that the end of a long message cuts: %s', async (_case, status, limit) => {
    const token = 'synthetic-token-0001';
    const message = `${'x'.repeat(limit - 10)}${token}`;
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ errors: [{ message }] }, { status })));
    const client = new RailwayClient({
      ...{ baseUrl: 'https://api.example.test', token, timeoutMs: 100, retryDelayMs: 1 },
    });
    const error: unknown = await client
      .graphql(z.unknown(), 'query { project(id: 1) { id } }', {})
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ComputeRejectedError);
    expect((error as Error).message).toMatch(/x\[redacted\]?$/);
  });
});
