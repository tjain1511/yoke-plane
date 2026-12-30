import type { FastifyRequest } from 'fastify';

/** Never write these, wherever an object that is logged carries them. */
const SECRET_KEYS = ['authorization', 'token', 'gatewayUrl', 'credential', 'headers', 'secret'];

/** Request lines hold the path without its query, which carries the session's gateway token. */
export const loggerOptions = (level: string) => ({
  level,
  base: { service: 'gateway' },
  redact: {
    paths: SECRET_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
    censor: '[redacted]',
  },
  serializers: {
    req: (request: FastifyRequest) => ({
      method: request.method,
      path: request.url.split('?', 1)[0],
      remoteAddress: request.ip,
    }),
  },
});
