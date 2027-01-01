import {
  CheckConnectorAddress,
  type ConnectorAddressCheck,
  type ConnectorAddressKind,
  type ConnectorDetail,
  type ConnectorHarnessSignInStart,
  FinishConnectorHarnessSignIn,
  HarnessKind,
  Id,
  StartConnectorHarnessSignIn,
} from '@yoke/contracts';
import {
  createConnectorHarnessSignInStart,
  endConnectorHarnessSignInStart,
  getConnectorHarnessSignInStart,
  type TenantContext,
  withTenant,
} from '@yoke/db';
import { answersAnybody, discover, OAuthError, oauthOptions } from '@yoke/oauth';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { signedIn } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { type HarnessConnector, isForHarness } from '../harness-connectors.ts';
import {
  endHarnessSignIn,
  refreshHarnessTools,
  requireOffered,
  storeHarnessSignIn,
} from '../harness-sign-in-store.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { requirePermission, runInTenant, stayMember, type TenantCall } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { loadSettings } from '../settings.ts';
import { signInFailed, SignInService } from '../sign-in-service.ts';
import { audit, credentialTarget, detailOf } from './connectors.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets' | 'newId'>;

/** The vendor's program gives up before that. This only bounds it. */
const LONGEST_MS = 15 * 60_000;
const CHECK_MS = 10_000;
const SignInParams = z.object({ signInId: Id });
const HarnessParams = z.object({ harness: HarnessKind });

/**
 * Signing in to a connector with the program of a harness, once for all sessions of a person (ADR 0053). No
 * transaction is open while the sign-in service is asked. Takes no `Idempotency-Key`: every start makes a
 * new address, and a record would hold a hash of the one-time code.
 */
export function registerConnectorHarnessSignInRoutes(app: FastifyInstance, deps: Deps): void {
  const { config, newId } = deps;
  const service = new SignInService(config);

  app.post(
    '/connectors/:connectorId/harness-sign-ins',
    async (request, reply): Promise<ConnectorHarnessSignInStart> => {
      signedIn(request);
      const { harness } = parse(StartConnectorHarnessSignIn, request.body);
      const id = newId();
      const { ctx, server, replaced } = await runInTenant(deps, request, reply, async (call) => {
        const { trx, now } = call;
        await stayMember(call);
        const { id: connectorId, name, url } = await signInTarget(call, harness);
        const expiresAt = new Date(now.getTime() + LONGEST_MS);
        const start = { id, connectorId, harness, expiresAt };
        const others = await createConnectorHarnessSignInStart(trx, call.ctx, start);
        await audit(call, 'start_harness_sign_in', connectorId, { harness });
        return { ctx: call.ctx, server: { name, url }, replaced: others };
      });
      await Promise.all(replaced.map((other) => service.cancelServer(other)));
      try {
        return { id, ...(await service.startServer(id, harness, server)) };
      } catch (error) {
        await forget(ctx, id);
        throw error;
      }
    },
  );

  app.post(
    '/connectors/:connectorId/harness-sign-ins/:signInId',
    async (request, reply): Promise<ConnectorDetail> => {
      signedIn(request);
      const { signInId } = parse(SignInParams, request.params);
      // Holds a one-time code: it goes to the vendor's program and nowhere else.
      const { returnAddress } = parse(FinishConnectorHarnessSignIn, request.body);
      const ctx = await runInTenant(deps, request, reply, async (call) => {
        await waiting(call, signInId);
        return call.ctx;
      });
      let stored: { connector: HarnessConnector; harness: HarnessKind };
      try {
        const credential = await service.finishServer(signInId, returnAddress);
        stored = await runInTenant(deps, request, reply, async (call) => {
          await stayMember(call);
          const { connector, harness, expiresAt } = await waiting(call, signInId);
          const isOver = expiresAt <= call.now;
          if (isOver || !(await endConnectorHarnessSignInStart(call.trx, call.ctx, signInId))) {
            throw signInFailed('expired', 'the sign-in has ended; start again');
          }
          await storeHarnessSignIn(deps, call, { connector, harness, credential, via: 'sign_in' });
          return { connector, harness };
        });
      } catch (error) {
        // Whatever went wrong, the program is over: the person starts again.
        await forget(ctx, signInId);
        throw error;
      }
      // The sign-in is good without the list, which can be asked for again.
      await refreshHarnessTools(deps, ctx, stored.connector, stored.harness).catch((error: unknown) => {
        request.log.warn({ err: error }, 'could not list the tools of a connector after a sign-in');
      });
      return runInTenant(deps, request, reply, (call) => detailOf(call, stored.connector.id));
    },
  );

  app.delete('/connectors/:connectorId/harness-sign-ins/:signInId', async (request, reply) => {
    signedIn(request);
    const { signInId } = parse(SignInParams, request.params);
    await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'connector.manage_own');
      if (!(await endConnectorHarnessSignInStart(call.trx, call.ctx, signInId))) throw notFound('sign-in');
    });
    await service.cancelServer(signInId);
    return reply.code(204).send();
  });

  // Possible whatever the settings say now.
  app.delete(
    '/connectors/:connectorId/harnesses/:harness/sign-in',
    async (request, reply): Promise<ConnectorDetail> => {
      signedIn(request);
      const { harness } = parse(HarnessParams, request.params);
      return runInTenant(deps, request, reply, async (call) => {
        await stayMember(call);
        const { connector } = await credentialTarget(call);
        await endHarnessSignIn(deps, call, { connectorId: connector.id, harness });
        return detailOf(call, connector.id);
      });
    },
  );

  app.post('/connector-address-checks', async (request, reply): Promise<ConnectorAddressCheck> => {
    signedIn(request);
    const { url } = parse(CheckConnectorAddress, request.body);
    await runInTenant(deps, request, reply, (call) => {
      requirePermission(call, 'connector.manage_own');
      return Promise.resolve();
    });
    const allowPrivate = config.YOKE_ALLOW_PRIVATE_CONNECTORS;
    if (!allowPrivate && new URL(url).protocol !== 'https:') {
      throw new ApiError('connector_not_allowed', 'the address of a connector has to start with https://');
    }
    return { kind: await kindOf(url, allowPrivate) };
  });

  /** The caller's connector for a harness, locked, if they may sign in to it now. */
  async function signInTarget(call: TenantCall, harness: HarnessKind): Promise<HarnessConnector> {
    const { connector } = await credentialTarget(call);
    requireOffered(config, await loadSettings(call.trx, call.ctx, config), [harness]);
    if (!isForHarness(connector) || connector.auth !== 'oauth' || !connector.harnesses.includes(harness)) {
      throw new ApiError('validation_failed', `the ${harness} harness does not sign in to this connector`);
    }
    return connector;
  }

  /** A sign-in of the caller that waits for them, and what it is for. */
  async function waiting(call: TenantCall, signInId: string) {
    requirePermission(call, 'connector.manage_own');
    const start = await getConnectorHarnessSignInStart(call.trx, call.ctx, signInId);
    if (!start) throw notFound('sign-in');
    const connector = await signInTarget(call, start.harness);
    if (connector.id !== start.connectorId) throw notFound('sign-in');
    return { ...start, connector };
  }

  async function forget(ctx: TenantContext, signInId: string): Promise<void> {
    await service.cancelServer(signInId);
    await withTenant(deps.db, ctx, (trx) => endConnectorHarnessSignInStart(trx, ctx, signInId));
  }
}

/** As the address tells anybody who asks. Registers nothing there. */
async function kindOf(url: string, allowPrivate: boolean): Promise<ConnectorAddressKind> {
  const options = oauthOptions({ allowPrivate, deadlineMs: CHECK_MS });
  try {
    if (await answersAnybody(url, options)) return 'open';
    const { server } = await discover(url, options);
    return server.registrationEndpoint === null ? 'own_application' : 'sign_in';
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    return error.failure === 'unreachable' ? 'unreachable' : 'unknown';
  }
}
