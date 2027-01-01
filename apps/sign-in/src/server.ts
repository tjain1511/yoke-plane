import { dropConnectionsAfter } from '@yoke/config';
import {
  HarnessSignInAnswer,
  healthResponse,
  Id,
  type LimitsServiceProblem,
  LimitsServiceRequest,
  ServerRenewal,
  type ServerSignInDone,
  ServerSignInFinish,
  ServerSignInStart,
  type ServerTools,
  ServerToolsRequest,
  SignInServiceStart,
  type SignInServiceProblem,
  type SignInServiceStep,
} from '@yoke/contracts';
import { LimitsUnavailableError, type SignInAnswer, SignInError } from '@yoke/harness-adapters';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { LimitReads } from './limits.ts';
import { ServerPrograms, type ServerProgramsOptions } from './server-sign-ins.ts';
import { beginHarnessSignIn, SignIns, type SignInsOptions } from './sign-ins.ts';

const Params = z.object({ id: Id });
/** A login may have 100,000 characters, which are longer in JSON. */
const LOGIN_BYTES = 256 * 1024;
/** Long, because a renewal that is cut loses a login. Within the limit of `closeOnSignal`. */
const SHUTDOWN_GRACE_MS = 7_000;
const digest = (text: string) => createHash('sha256').update(text).digest();

export interface SignInServerDependencies {
  /** The api's, and nobody else's. */
  token: string;
  logger: NonNullable<FastifyServerOptions['logger']>;
  options?: SignInsOptions & ServerProgramsOptions;
}

/**
 * Runs the vendors' own programs for the api only: to sign people in, also to the MCP servers that admit
 * only these programs, and to read the limits of a plan (ADR 0032, 0053). Nothing is kept: a login is in the answer to the last step of a sign-in, and the api stores
 * it. Bodies are never logged.
 */
export function buildServer({ token, logger, options }: SignInServerDependencies): FastifyInstance {
  const app = Fastify({ logger, bodyLimit: 16 * 1024 });
  const waiting = {
    ...options,
    onEnd: (signInId: string, how: string) => {
      app.log.info({ signInId, how }, 'sign-in ended');
      options?.onEnd?.(signInId, how);
    },
  };
  const signIns = new SignIns<SignInAnswer, SignInServiceStep>(waiting);
  const serverSignIns = new SignIns<string, string>(waiting);
  const programs = new ServerPrograms(options);
  const limits = new LimitReads(options);
  const expected = digest(`Bearer ${token}`);

  app.get('/healthz', () => healthResponse('sign-in'));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof SignInError) {
      const { problem, message } = error;
      request.log.warn({ problem }, 'sign-in failed');
      return reply.code(422).send({ problem, message } satisfies SignInServiceProblem);
    }
    if (error instanceof LimitsUnavailableError) {
      const { reason, message } = error;
      request.log.warn({ reason, cause: message }, 'no limits');
      return reply.code(422).send({ limits: reason } satisfies LimitsServiceProblem);
    }
    if (error instanceof z.ZodError) return reply.code(400).send({ error: 'the request is not valid' });
    const status = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'the request cannot be read' });
    }
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ error: 'something went wrong' });
  });

  app.register((scope, _options, done) => {
    scope.addHook('onRequest', async (request, reply) => {
      if (timingSafeEqual(digest(request.headers.authorization ?? ''), expected)) return;
      await reply.code(401).send({ error: 'unknown caller' });
    });
    scope.put('/sign-ins/:id', async (request) => {
      const { harness } = SignInServiceStart.parse(request.body);
      const { id } = Params.parse(request.params);
      const started = await signIns.start(id, (home) => beginHarnessSignIn(harness, home, options));
      request.log.info({ signInId: id, harness }, 'sign-in started');
      return started;
    });
    scope.post('/sign-ins/:id', (request) =>
      signIns.answer(Params.parse(request.params).id, HarnessSignInAnswer.parse(request.body)),
    );
    scope.delete('/sign-ins/:id', async (request, reply) => {
      await signIns.end(Params.parse(request.params).id, 'cancelled');
      return reply.code(204).send();
    });
    scope.put('/server-sign-ins/:id', async (request) => {
      const { harness, server } = ServerSignInStart.parse(request.body);
      const { id } = Params.parse(request.params);
      const started = await serverSignIns.start(id, (home) => programs.begin(harness, server, home));
      request.log.info({ signInId: id, harness }, 'sign-in to a server started');
      return started;
    });
    scope.post('/server-sign-ins/:id', async (request): Promise<ServerSignInDone> => {
      const { returnAddress } = ServerSignInFinish.parse(request.body);
      return { credential: await serverSignIns.answer(Params.parse(request.params).id, returnAddress) };
    });
    scope.delete('/server-sign-ins/:id', async (request, reply) => {
      await serverSignIns.end(Params.parse(request.params).id, 'cancelled');
      return reply.code(204).send();
    });
    scope.post('/server-renewals', { bodyLimit: LOGIN_BYTES }, async (request): Promise<ServerSignInDone> => {
      const credential = await programs.renew(ServerRenewal.parse(request.body));
      request.log.info('sign-in to a server renewed');
      return { credential };
    });
    scope.post('/server-tools', { bodyLimit: LOGIN_BYTES }, async (request): Promise<ServerTools> => ({
      tools: await programs.tools(ServerToolsRequest.parse(request.body)),
    }));
    scope.post('/limits', { bodyLimit: LOGIN_BYTES }, async (request) => {
      const { harness, login } = LimitsServiceRequest.parse(request.body);
      const read = await limits.read(harness, login);
      request.log.info({ harness }, 'limits read');
      return read;
    });
    done();
  });

  app.addHook('preClose', (done) => {
    dropConnectionsAfter(app.server, SHUTDOWN_GRACE_MS);
    done();
  });
  app.addHook('onClose', async () => {
    await Promise.all([signIns.close(), serverSignIns.close()]);
    await programs.close();
  });
  return app;
}
