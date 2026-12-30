import type { FastifyRequest } from 'fastify';

/** Never write these, wherever an object that is logged carries them. */
const SECRET_KEYS = [
  'authorization',
  'cookie',
  '["set-cookie"]',
  '["x-csrf-token"]',
  'token',
  'secret',
  'resumeToken',
  'gatewayUrl',
  'secretEnv',
  'credential',
  'credentials',
  'apiKey',
  'client_secret',
  'id_token',
];
const dotted = (prefix: string, key: string) =>
  key.startsWith('[') ? `${prefix}${key}` : `${prefix}.${key}`;

/** Request lines hold the path without its query, which carries the sign-in code on the callback. */
export const loggerOptions = (level: string) => ({
  level,
  base: { service: 'api' },
  redact: {
    paths: SECRET_KEYS.flatMap((key) => [key, dotted('*', key), dotted('*.*', key)]),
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
