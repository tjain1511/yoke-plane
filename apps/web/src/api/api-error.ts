import { ErrorCode, ErrorEnvelope } from '@yoke/contracts';
import { z } from 'zod';

/** The stable codes of the API, plus two for when no usable answer arrived. */
export type ApiErrorCode = ErrorCode | 'network' | 'invalid_response';

export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly code: ApiErrorCode;
  readonly details: Record<string, unknown>;
  /** 0 when there was no response. */
  readonly status: number;

  constructor(code: ApiErrorCode, message: string, status: number, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  429: 'rate_limited',
};

/** A body without our envelope comes from a proxy in between, so only the status is known. */
export function errorFromResponse(status: number, body: unknown): ApiError {
  const parsed = ErrorEnvelope.safeParse(body);
  if (parsed.success) {
    const { code, message, details } = parsed.data.error;
    return new ApiError(code, message, status, details);
  }
  return new ApiError(
    CODE_BY_STATUS[status] ?? 'internal',
    `The server answered with status ${String(status)}.`,
    status,
  );
}

export const hasCode = (error: unknown, code: ApiErrorCode): error is ApiError =>
  error instanceof ApiError && error.code === code;

/** Text to show a person. Messages from the API are written for that; others are not. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something unexpected happened. Try again.';
}

const InvalidFields = z.object({
  fields: z.array(z.object({ path: z.string(), message: z.string() })),
});

/** The fields that the server found wrong, when it says so. */
export function invalidFields(error: unknown): { path: string; message: string }[] {
  const details = hasCode(error, 'validation_failed') ? InvalidFields.safeParse(error.details) : null;
  return details?.success ? details.data.fields : [];
}
