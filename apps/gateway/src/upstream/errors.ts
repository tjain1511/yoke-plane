import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { AddressNotAllowedError } from '@yoke/config';

/**
 * A connector did not do what it was asked. The message is for the agent and the user, so it never
 * holds a credential or an address.
 */
export class UpstreamError extends Error {
  override readonly name = 'UpstreamError';
  /** Whether the connection may still be used. */
  readonly keepsConnection: boolean;
  /** The server wants another credential, which it has to say before doing anything. */
  readonly unauthorized: boolean;
  constructor(
    message: string,
    {
      keepsConnection = false,
      unauthorized = false,
    }: { keepsConnection?: boolean; unauthorized?: boolean } = {},
  ) {
    super(message);
    this.keepsConnection = keepsConnection;
    this.unauthorized = unauthorized;
  }
}

/** The answer is longer than this installation allows. */
export class ResponseTooLargeError extends Error {
  override readonly name = 'ResponseTooLargeError';
}

/** The server forgot the MCP session, which it has to say before doing anything. */
export const isSessionLost = (error: unknown): boolean =>
  error instanceof StreamableHTTPError && error.code === 404;

const isLocal = (error: McpError, code: ErrorCode, message: string): boolean =>
  error.code === (code as number) && error.message === `MCP error ${String(code)}: ${message}`;

/** Turns any failure of a connector into one that can be shown. `credential` is removed from it. */
export function toUpstreamError(error: unknown, credential: string | null): UpstreamError {
  if (error instanceof UpstreamError) return error;
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof ResponseTooLargeError) {
      return new UpstreamError('the answer of the connector is too long');
    }
    if (cause instanceof AddressNotAllowedError) {
      return new UpstreamError("this installation does not allow the connector's address");
    }
  }
  if (error instanceof StreamableHTTPError) {
    const { code } = error;
    if (code === 401 || code === 403) {
      return new UpstreamError('the connector refused the credential', { unauthorized: code === 401 });
    }
    return new UpstreamError(
      code !== undefined && code >= 300
        ? `the connector answered with HTTP status ${String(code)}`
        : 'the connector does not speak MCP at its address',
    );
  }
  if (error instanceof McpError) {
    // Servers use the codes of the first two for errors of their own, so the SDK's text decides.
    if (isLocal(error, ErrorCode.RequestTimeout, 'Request timed out')) {
      return new UpstreamError('the connector did not answer in time');
    }
    if (isLocal(error, ErrorCode.ConnectionClosed, 'Connection closed')) {
      return new UpstreamError('the connection to the connector ended');
    }
    // The server's own words. It is trusted with the credential, but not to keep it out of errors.
    const shown = credential === null ? error.message : error.message.replaceAll(credential, '[redacted]');
    const text = shown.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[address]').slice(0, 1_000);
    return new UpstreamError(`the connector refused the request: ${text}`, { keepsConnection: true });
  }
  if (error instanceof Error && error.name === 'ZodError') {
    return new UpstreamError('the connector sent an answer that is not valid MCP');
  }
  return new UpstreamError('the connector cannot be reached');
}
