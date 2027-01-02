import type { ErrorCode, ErrorEnvelope } from '@yoke/contracts';
import { InvalidCursorError } from '@yoke/db';
import type { Permission } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { refusals } from '../metrics.ts';

export const STATUS: Record<ErrorCode, number> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  validation_failed: 400,
  conflict: 409,
  idempotency_key_required: 400,
  idempotency_key_reused: 409,
  csrf_failed: 403,
  harness_not_enabled: 422,
  harness_account_required: 422,
  auth_mode_not_allowed: 422,
  provider_incompatible: 422,
  quota_exceeded: 429,
  session_closed: 409,
  turn_not_running: 409,
  activity_not_stoppable: 409,
  approval_not_pending: 409,
  rate_limited: 429,
  internal: 500,
  not_implemented: 501,
  connector_not_allowed: 422,
  setting_locked: 422,
  budget_exceeded: 429,
  not_allowed_by_policy: 422,
  account_pool_exhausted: 429,
  signature_invalid: 401,
  connector_sign_in_failed: 422,
  harness_sign_in_failed: 422,
  machine_not_running: 409,
  machine_gone: 409,
  not_supported_by_machine: 422,
  model_not_available: 422,
  mode_not_available: 422,
  session_busy: 409,
  git_account_required: 422,
  git_host_failed: 422,
  repository_not_ready: 409,
  image_too_large: 413,
  image_type_not_supported: 415,
  too_many_images: 422,
  images_not_supported: 422,
  compaction_not_supported: 422,
  workspace_failed: 422,
};

/** A refusal to audit. Set it when the caller lacked a permission, also if the answer hides that. */
export interface Denial {
  permission?: Permission;
  /** What was refused, when it was not for lack of a permission. */
  action?: string;
  detail?: Record<string, unknown>;
  targetType: string;
  targetId: string | null;
}

/** An expected failure, sent to the client as it is. Throwing it rolls the request's transaction back. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;
  readonly denial: Denial | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    extra: { details?: Record<string, unknown>; denial?: Denial } = {},
  ) {
    super(message);
    this.code = code;
    this.details = extra.details;
    this.denial = extra.denial;
  }
}

export const notFound = (what: string, denial?: Denial): ApiError =>
  new ApiError('not_found', `${what} not found`, denial && { denial });

const envelope = ({ code, message, details }: ApiError): ErrorEnvelope => ({
  error: { code, message, ...(details && { details }) },
});

/** Every failure leaves through here, in the one envelope. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      refusals.inc({ code: error.code });
      const wait = error.details?.['retryAfterSeconds'];
      if (typeof wait === 'number') reply.header('retry-after', String(wait));
      return reply.code(STATUS[error.code]).send(envelope(error));
    }
    if (error instanceof InvalidCursorError) {
      return reply.code(400).send(envelope(new ApiError('validation_failed', error.message)));
    }
    // Raised by Fastify for a request it cannot read: bad JSON, a body that is too large, and so on.
    const status = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined;
    if (error instanceof Error && typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send(envelope(new ApiError('validation_failed', error.message)));
    }
    refusals.inc({ code: 'internal' });
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send(envelope(new ApiError('internal', 'something went wrong')));
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send(envelope(notFound('route'))));
}
