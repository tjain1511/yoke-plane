import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { describeTools } from '../catalogue.ts';
import { toUpstreamError } from './errors.ts';
import { createHttpTransport } from './http.ts';

describe('errors of a connector', () => {
  const shown = (error: unknown) => toUpstreamError(error, 'tok-123').message;
  it('are named without their address or credential', () => {
    const failed = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 10.0.0.5:443') });
    expect(shown(failed)).toBe('the connector cannot be reached');
    expect(shown(new StreamableHTTPError(401, 'body with tok-123'))).toBe(
      'the connector refused the credential',
    );
    expect(shown(new StreamableHTTPError(502, 'body'))).toBe('the connector answered with HTTP status 502');
    expect(shown(new McpError(-32602, 'bad tok-123 for https://in.example/x?y=1'))).toContain(
      'bad [redacted] for [address]',
    );
  });
  it('include that its name does not exist', async () => {
    const limits = { allowPrivate: false, maxResponseBytes: 1_000 };
    const target = { url: 'https://missing.invalid/mcp', headers: {} };
    const transport = createHttpTransport(target, limits, () => undefined);
    const error: unknown = await transport
      .send({ jsonrpc: '2.0', id: 1, method: 'ping' })
      .catch((thrown: unknown) => thrown);
    expect(shown(error)).toBe('the connector cannot be reached');
  });
  it('are told apart from those of the client library with the same code', () => {
    const own = McpError.fromError(ErrorCode.ConnectionClosed, 'Connection closed');
    expect(toUpstreamError(own, null)).toMatchObject({
      message: 'the connection to the connector ended',
      keepsConnection: false,
    });
    expect(toUpstreamError(new McpError(-32000, 'quota used up'), null)).toMatchObject({
      message: expect.stringContaining('quota used up') as string,
      keepsConnection: true,
    });
  });
});

it('hashes a tool by what it says, not by the order it says it in', () => {
  const one = {
    name: 'a',
    description: 'd',
    inputSchema: { type: 'object' as const, properties: { x: {}, y: {} } },
  };
  const two = {
    inputSchema: { properties: { y: {}, x: {} }, type: 'object' as const },
    description: 'd',
    name: 'a',
  };
  const other = { name: 'b', inputSchema: { type: 'object' as const } };
  expect(describeTools([one, other]).hash).toBe(describeTools([other, two]).hash);
  expect(describeTools([{ ...one, description: 'e' }, other]).hash).not.toBe(
    describeTools([one, other]).hash,
  );
});
