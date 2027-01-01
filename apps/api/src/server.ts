import cookie from '@fastify/cookie';
import { RUNTIME_CONTROL_CHANNEL } from '@yoke/contracts';
import {
  ACCESS_CHANGES_CHANNEL,
  pingDb,
  RIGHTS_CHANGES_CHANNEL,
  RUNTIME_CONNECTIONS_CHANNEL,
  SESSION_EVENTS_CHANNEL,
  startListener,
  WORKSPACE_ANSWERS_CHANNEL,
  WorkspaceAnswers,
} from '@yoke/db';
import { createIdentityIssuer, keyringFrom } from '@yoke/secrets';
import Fastify, { type FastifyInstance, LogController } from 'fastify';
import { AccessHub } from './access/hub.ts';
import { PageFront } from './access/page-front.ts';
import { sshAddress } from './access/ssh/address.ts';
import { SshFront } from './access/ssh/server.ts';
import { requireAuthentication } from './auth/authenticate.ts';
import { deriveKeys } from './auth/keys.ts';
import { registerAuthRoutes } from './auth/routes.ts';
import type { ApiDependencies } from './dependencies.ts';
import { GitAccounts } from './git-accounts.ts';
import { registerErrorHandling } from './http/errors.ts';
import { registerHealth } from './http/health.ts';
import { registerWebhookReceiver } from './hooks/receive.ts';
import { tenantRoutes } from './http/tenant.ts';
import { registerMetrics } from './metrics.ts';
import { registerManageEndpoint } from './manage/server.ts';
import { openApiDocument } from './openapi.ts';
import { PreviewFront } from './previews/front.ts';
import { registerAccessRoutes } from './routes/access.ts';
import { registerAccountPoolRoutes } from './routes/account-pools.ts';
import { registerAttachmentRoutes } from './routes/attachments.ts';
import { registerAuditRoutes } from './routes/audit.ts';
import { registerBackgroundRoutes } from './routes/background.ts';
import { registerConnectorHarnessSignInRoutes } from './routes/connector-harness-sign-ins.ts';
import { registerMachineServerRoutes } from './routes/machine-servers.ts';
import { registerMachineSignInRoutes } from './routes/machine-sign-ins.ts';
import { registerConnectorOAuthCallback, registerConnectorOAuthRoutes } from './routes/connector-oauth.ts';
import { registerConnectorRoutes } from './routes/connectors.ts';
import { registerBackgroundControlRoutes } from './routes/background-control.ts';
import { registerConversationRoutes } from './routes/conversation.ts';
import { registerEventSubscriptionRoutes } from './routes/event-subscriptions.ts';
import { registerEventRoutes } from './routes/events.ts';
import { registerGitCallback, registerGitRoutes } from './routes/git.ts';
import { registerHarnessAccountRoutes } from './routes/harness-accounts.ts';
import { registerHarnessSignInRoutes } from './routes/harness-sign-ins.ts';
import { registerHarnessModelRoutes } from './routes/harness-models.ts';
import { identityIssuerUrl, registerIdentityRoutes } from './routes/identity.ts';
import { registerMeRoutes } from './routes/me.ts';
import { registerMemberRoutes } from './routes/members.ts';
import { registerProjectRoutes } from './routes/projects.ts';
import { registerProviderProfileRoutes } from './routes/provider-profiles.ts';
import { registerSecretSourceRoutes } from './routes/secret-sources.ts';
import { registerSessionDefaultRoutes } from './routes/session-defaults.ts';
import { registerSessionRepositoryRoutes } from './routes/session-repository.ts';
import { registerSessionRoutes } from './routes/sessions.ts';
import { registerPageRoutes } from './routes/pages.ts';
import { registerPlatformSettingsRoutes, registerSettingsRoutes } from './routes/settings.ts';
import { registerPluginRoutes } from './routes/plugins.ts';
import { registerSkillRoutes } from './routes/skills.ts';
import { registerSshKeyRoutes } from './routes/ssh-keys.ts';
import { registerTimelineRoutes } from './routes/timeline.ts';
import { registerPersonalTokenRoutes, registerTokenRoutes } from './routes/tokens.ts';
import { registerUsageRoutes } from './routes/usage.ts';
import { registerWebhookRoutes } from './routes/webhooks.ts';
import { registerWorkspaceRoutes } from './routes/workspace.ts';
import { RuntimeHub } from './runtime/hub.ts';
import { AwsSignIns } from './aws-sign-ins.ts';
import { SecretLeases } from './secret-leases.ts';
import { refuseUpgrade } from './sockets.ts';
import { SourceReader } from './source-reader.ts';
import { SessionStreams } from './stream/session-streams.ts';

export interface ServerOptions {
  /** Told about every route as it is registered, so that a test can cover all of them. */
  onRoute?: (route: { method: string; url: string }) => void;
}

/** Wires the api together. `close()` ends event streams and runtime connections first. */
export function buildServer(deps: ApiDependencies, { onRoute }: ServerOptions = {}): FastifyInstance {
  const { config, db, logger, newId } = deps;
  const app = Fastify({
    logger,
    genReqId: newId,
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
  });
  if (onRoute) {
    app.addHook('onRoute', ({ method, url }) => {
      for (const one of [method].flat()) onRoute({ method: one, url });
    });
  }
  const keys = deriveKeys(config.YOKE_SESSION_SECRET);
  const streams = new SessionStreams();
  const identity = createIdentityIssuer({
    db,
    clock: deps.clock,
    keyring: keyringFrom(config),
    issuer: identityIssuerUrl(config),
  });
  const awsSignIns = new AwsSignIns(deps);
  const sources = new SourceReader({ ...deps, identity, awsSignIns });
  const leases = new SecretLeases({ ...deps, sources }, app.log);
  const git = new GitAccounts(deps);
  const answers = new WorkspaceAnswers();
  const runtimes = new RuntimeHub({ ...deps, sources, leases, git }, app.log);
  const access = new AccessHub({ ...deps, parseCookies: (header) => app.parseCookie(header) }, app.log);
  const pages = new PageFront(deps, access, new PreviewFront({ ...deps, answers }, keys, app.log), app.log);
  const sshAt = sshAddress(config);
  const ssh = sshAt && new SshFront(deps, access, sshAt, app.log);

  app.decorateRequest('authentication', null);
  app.addHook('onRequest', (request, reply, done) => {
    reply.header('x-request-id', request.id);
    done();
  });
  // Clients that send a JSON content type on a request without a body mean no body.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (body === '') done(null, undefined);
    else void parseJson(request, body as string, done);
  });
  registerErrorHandling(app);
  registerHealth(app, () => pingDb(db));
  registerMetrics(app, config);

  app.register(cookie);
  app.register((scope, _options, done) => {
    registerAuthRoutes(scope, deps, keys);
    done();
  });
  app.register(
    (scope, _options, done) => {
      requireAuthentication(scope, deps, keys);
      registerMeRoutes(scope, deps, keys);
      registerPersonalTokenRoutes(scope, deps);
      registerSshKeyRoutes(scope, deps);
      registerPlatformSettingsRoutes(scope, deps);
      scope.register(
        (organization, _organizationOptions, organizationDone) => {
          const tenant = tenantRoutes(deps);
          registerProjectRoutes(organization, tenant);
          registerProviderProfileRoutes(organization, tenant, deps);
          registerHarnessAccountRoutes(organization, tenant, deps);
          registerHarnessSignInRoutes(organization, deps);
          registerHarnessModelRoutes(organization, tenant, config);
          registerConnectorRoutes(organization, tenant, deps);
          registerConnectorOAuthRoutes(organization, deps, keys);
          registerConnectorHarnessSignInRoutes(organization, deps);
          registerMachineSignInRoutes(organization, deps, access);
          registerGitRoutes(organization, tenant, deps, keys, git);
          registerSkillRoutes(organization, tenant, deps, git);
          registerPluginRoutes(organization, tenant, deps, git);
          registerSecretSourceRoutes(organization, tenant, deps, sources, awsSignIns, leases);
          registerSessionRoutes(organization, tenant, deps);
          registerSessionRepositoryRoutes(organization, tenant, deps, git);
          registerWorkspaceRoutes(organization, tenant, { ...deps, answers }, keys);
          registerBackgroundRoutes(organization, { ...deps, answers });
          registerMachineServerRoutes(organization, { ...deps, answers });
          registerSessionDefaultRoutes(organization, tenant, config);
          registerAccessRoutes(organization, tenant, config, sshAt);
          registerConversationRoutes(organization, tenant, deps);
          registerBackgroundControlRoutes(organization, tenant);
          registerAttachmentRoutes(organization, tenant, deps);
          registerTimelineRoutes(organization, tenant);
          registerAuditRoutes(organization, tenant);
          registerSettingsRoutes(organization, tenant, deps);
          registerUsageRoutes(organization, tenant, config);
          registerMemberRoutes(organization, tenant, deps, git);
          registerEventRoutes(organization, deps, streams);
          registerTokenRoutes(organization, tenant, deps);
          registerAccountPoolRoutes(organization, tenant);
          registerWebhookRoutes(organization, tenant, deps);
          registerEventSubscriptionRoutes(organization, tenant, deps);
          organizationDone();
        },
        { prefix: '/orgs/:orgSlug' },
      );
      done();
    },
    { prefix: '/api/v1' },
  );

  app.register((scope, _options, done) => {
    registerPageRoutes(scope, deps, pages);
    done();
  });

  // Describes the interface and nothing of what is behind it, so anybody may read it.
  app.get('/api/v1/openapi.json', () => openApiDocument());
  registerIdentityRoutes(app, identity);
  app.register((scope, _options, done) => {
    registerWebhookReceiver(scope, deps);
    registerConnectorOAuthCallback(scope, deps, keys);
    registerGitCallback(scope, deps, keys, git);
    done();
  });
  registerManageEndpoint(app, deps);

  // One connection listens for the whole process. Payloads carry IDs only.
  let listener: ReturnType<typeof startListener> | undefined;
  if (ssh) app.addHook('onListen', () => ssh.listen());
  app.addHook('onReady', (done) => {
    pages.standBefore(app.server);
    app.server.on('upgrade', (request, socket, head) => {
      if (pages.upgrade(request, socket, head)) return;
      const path = request.url?.split('?', 1)[0] ?? '';
      if (runtimes.upgrade(path, request, socket, head)) return;
      if (!access.upgrade(path, request, socket, head)) refuseUpgrade(socket, 404);
    });
    runtimes.start();
    access.start();
    leases.start();
    identity.rewrap().catch((error: unknown) => {
      app.log.error({ err: error }, 'could not move the identity key to the current key');
    });
    listener = startListener({
      connectionString: config.DATABASE_URL,
      applicationName: 'yoke-api-listener',
      channels: {
        [SESSION_EVENTS_CHANNEL]: (payload) => {
          streams.notified(payload);
        },
        // Streams check on waking whether their reader may still see the session.
        [RIGHTS_CHANGES_CHANNEL]: (payload) => {
          streams.wakeAll();
          access.changed(payload);
        },
        [ACCESS_CHANGES_CHANNEL]: (payload) => {
          access.changed(payload);
        },
        [RUNTIME_CONTROL_CHANNEL]: (payload) => {
          runtimes.controlNotified(payload);
        },
        [WORKSPACE_ANSWERS_CHANNEL]: (payload) => {
          answers.notified(payload);
        },
        [RUNTIME_CONNECTIONS_CHANNEL]: (payload) => {
          runtimes.connectionNotified(payload);
        },
      },
      onConnected: () => {
        streams.wakeAll();
        runtimes.dispatchAll();
        access.changed('');
      },
      onError: (error) => {
        app.log.warn({ err: error }, 'notification listener lost its connection');
      },
    });
    done();
  });
  app.addHook('preClose', async () => {
    // Node waits forever for a connection that never sent a request, as browsers open in advance.
    const drop = setTimeout(() => {
      app.server.closeAllConnections();
    }, deps.timings.shutdownGraceMs);
    app.server.once('close', () => {
      clearTimeout(drop);
    });
    streams.closeAll();
    pages.close();
    await ssh?.close();
    await access.close();
    await Promise.all([runtimes.close(), leases.close(), listener?.close()]);
  });
  return app;
}
