import { Readable } from 'node:stream';
import {
  ArtifactContentQuery,
  FileContentQuery,
  Id,
  OpenPreviewQuery,
  type Preview,
  PreviewTarget,
  WorkspaceQuery,
} from '@yoke/contracts';
import { deleteArtifact, getArtifact, withTenant } from '@yoke/db';
import { canBePreviewed } from '@yoke/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { signedIn } from '../auth/authenticate.ts';
import type { SessionKeys } from '../auth/keys.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { canBeShown, sendAs } from '../http/files.ts';
import { describeRange, rangeOf } from '../http/ranges.ts';
import {
  type Caller,
  readableSession,
  runInTenant,
  sessionIdOf,
  stayMember,
  type TenantCall,
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { previewAddress } from '../previews/front.ts';
import type { PreviewClaims } from '../previews/token.ts';
import { askWorkspace, readMachineFile, sessionOutputs, tooLarge, type WorkspaceDeps } from '../workspace.ts';

type PreviewOf = Omit<PreviewClaims, 'expiresAt'> & { path: string };

const ArtifactParams = z.object({ artifactId: Id });

const nameOf = (path: string): string => path.split('/').at(-1) ?? 'file';

/** The files, the history and the outputs of a session (ADR 0037). */
export function registerWorkspaceRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: WorkspaceDeps & Pick<ApiDependencies, 'artifacts'>,
  keys: SessionKeys,
): void {
  const { db, config, clock, artifacts: store } = deps;

  // A question, not a change. It is a POST so that paths stay out of addresses and logs.
  app.post('/sessions/:sessionId/workspace/query', async (request, reply) => {
    const query = parse(WorkspaceQuery, request.body);
    const { answer } = await askWorkspace(deps, request, reply, query, {
      check: (settings) => {
        const limit = settings['workspace.maxViewBytes'].value;
        if (query.kind !== 'file') return;
        if (query.offset >= limit) throw tooLarge(limit);
        query.length = Math.min(query.length, limit - query.offset);
      },
    });
    return answer;
  });

  app.get('/sessions/:sessionId/workspace/file', async (request: FastifyRequest, reply: FastifyReply) => {
    const { path, commit = null, download } = parse(FileContentQuery, request.query);
    let limit = 0;
    let caller: Caller | undefined;
    const {
      file,
      range: part,
      content,
    } = await readMachineFile(
      async (query) => {
        const { answer, ctx } = await askWorkspace(deps, request, reply, query, {
          check: (settings) => {
            limit = settings['workspace.maxDownloadBytes'].value;
          },
        });
        caller = ctx;
        return answer;
      },
      { path, commit, range: request.headers.range, limit: () => limit },
    );
    const saved = download === '1' || !canBeShown(file.mediaType);
    // The parts of a film are one look at it.
    if (saved && caller) {
      const ctx = caller;
      await withTenant(db, ctx, (trx) =>
        appendUserAction(
          trx,
          {
            ...{ organizationId: ctx.organizationId, userId: ctx.userId },
            ...(ctx.via && { via: ctx.via }),
            action: 'workspace.download',
            target: { type: 'session', id: sessionIdOf(request) },
            detail: { path, commit, bytes: file.bytes },
          },
          clock.now(),
        ),
      );
    }
    sendAs(reply, { name: nameOf(path), mediaType: file.mediaType, download: saved });
    const { status, headers } = describeRange(part, file.bytes);
    reply.code(status).headers({ ...headers, 'cache-control': 'private, no-store' });
    if (part === 'unsatisfiable') return reply.send('');
    return reply.send(Readable.from(content, { objectMode: false }));
  });

  /** Where the target is, for somebody who may see it. */
  const previewed = async (call: TenantCall, target: PreviewTarget): Promise<PreviewOf> => {
    const { trx, ctx, request, now } = call;
    const { id: webSessionId } = signedIn(request);
    let path: string;
    if (target.kind === 'file') {
      ({ path } = target);
      await writableSession(call, sessionIdOf(request), 'workspace.read');
    } else {
      const session = await readableSession(call, sessionIdOf(request));
      const artifact = await getArtifact(trx, ctx, { id: target.artifactId, sessionId: session.id });
      if (!artifact) throw notFound('artifact');
      ({ path } = artifact);
    }
    if (!canBePreviewed(path))
      throw new ApiError('validation_failed', 'only HTML and SVG have such a preview');
    const sessionId = sessionIdOf(request);
    await appendUserAction(
      trx,
      {
        ...{ organizationId: ctx.organizationId, userId: ctx.userId },
        action: 'workspace.preview',
        target: { type: 'session', id: sessionId },
        detail: {
          path,
          ...(target.kind === 'file' ? { commit: target.commit } : { artifactId: target.artifactId }),
        },
      },
      now,
    );
    const { organizationId, userId } = ctx;
    return { organizationId, userId, sessionId, webSessionId, target, path };
  };

  app.post('/sessions/:sessionId/previews', async (request, reply): Promise<Preview> => {
    const target = parse(PreviewTarget, request.body);
    return previewAddress(
      deps,
      keys,
      await runInTenant(deps, request, reply, (call) => previewed(call, target)),
    );
  });

  // The same as a link, for a tab of its own.
  app.get('/sessions/:sessionId/previews/open', async (request, reply) => {
    const target = parse(OpenPreviewQuery, request.query);
    const about = await runInTenant(deps, request, reply, (call) => previewed(call, target));
    const { url } = previewAddress(deps, keys, about);
    if (url === null) {
      throw new ApiError('not_implemented', 'this installation has no address for pages of a session');
    }
    return reply
      .headers({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      .redirect(url, 303);
  });

  app.get(
    '/sessions/:sessionId/outputs',
    tenant(async (call) => {
      const session = await readableSession(call, sessionIdOf(call.request));
      return sessionOutputs(call, config, session);
    }),
  );

  app.get(
    '/sessions/:sessionId/artifacts/:artifactId',
    tenant(async (call) => {
      const { trx, ctx, request, reply, now } = call;
      const session = await readableSession(call, sessionIdOf(request));
      const { artifactId: id } = parse(ArtifactParams, request.params);
      const { download } = parse(ArtifactContentQuery, request.query);
      const artifact = await getArtifact(trx, ctx, { id, sessionId: session.id });
      if (!artifact) throw notFound('artifact');
      // Whether the reader may still see it is asked each time.
      const etag = `"${artifact.sha256}"`;
      reply.headers({ etag, 'cache-control': 'private, no-cache' });
      if (request.headers['if-none-match'] === etag) {
        reply.code(304);
        return;
      }
      // Another version than the one that the browser has a part of is sent from the start.
      const known = request.headers['if-range'];
      const isSame = known === undefined || known === etag;
      const range = rangeOf(isSame ? request.headers.range : undefined, artifact.bytes);
      const { status, headers } = describeRange(range, artifact.bytes);
      const part = range === null || range === 'unsatisfiable' ? undefined : range;
      const content = await store.read(
        trx,
        ctx,
        id,
        part && { offset: part.start, length: part.end - part.start + 1 },
      );
      if (!content) throw notFound('artifact');
      if (download === '1') {
        await appendUserAction(
          trx,
          {
            ...{ organizationId: ctx.organizationId, userId: ctx.userId },
            ...(ctx.via && { via: ctx.via }),
            action: 'artifact.download',
            target: { type: 'artifact', id },
            detail: { sessionId: session.id, path: artifact.path, bytes: artifact.bytes },
          },
          now,
        );
      }
      const { path, mediaType } = artifact;
      sendAs(reply, { name: nameOf(path), mediaType, download: download === '1' });
      reply.code(status).headers(headers);
      if (range === 'unsatisfiable') return '';
      return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    }),
  );

  app.delete(
    '/sessions/:sessionId/artifacts/:artifactId',
    tenant(async (call) => {
      const { trx, ctx, request, reply, now } = call;
      await stayMember(call);
      const session = await writableSession(call, sessionIdOf(request), 'workspace.read');
      const { artifactId: id } = parse(ArtifactParams, request.params);
      const artifact = await getArtifact(trx, ctx, { id, sessionId: session.id });
      if (!artifact) throw notFound('artifact');
      await deleteArtifact(trx, ctx, store, { id, now });
      await appendUserAction(
        trx,
        {
          ...{ organizationId: ctx.organizationId, userId: ctx.userId },
          ...(ctx.via && { via: ctx.via }),
          action: 'artifact.delete',
          target: { type: 'artifact', id },
          detail: { sessionId: session.id, path: artifact.path, bytes: artifact.bytes },
        },
        now,
      );
      reply.code(204);
    }),
  );
}
