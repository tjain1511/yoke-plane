import { Readable } from 'node:stream';
import {
  ArtifactContentQuery,
  FILE_CHUNK_BYTES,
  FileContentQuery,
  Id,
  WorkspaceQuery,
} from '@yoke/contracts';
import { deleteArtifact, getArtifact, withTenant } from '@yoke/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { canBeShown, sendAs } from '../http/files.ts';
import {
  readableSession,
  sessionIdOf,
  stayMember,
  type TenantRoutes,
  writableSession,
} from '../http/tenant.ts';
import { parse } from '../http/validation.ts';
import { askWorkspace, sessionOutputs, type WorkspaceDeps } from '../workspace.ts';

const ArtifactParams = z.object({ artifactId: Id });

const nameOf = (path: string): string => path.split('/').at(-1) ?? 'file';
const tooLarge = (limit: number) =>
  new ApiError('workspace_failed', `the file has more than ${String(limit)} bytes`, {
    details: { problem: 'too_large', limit },
  });

/** The files, the history and the outputs of a session (ADR 0037). */
export function registerWorkspaceRoutes(
  app: FastifyInstance,
  tenant: TenantRoutes,
  deps: WorkspaceDeps & Pick<ApiDependencies, 'artifacts'>,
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

  /** One part after the other, so that neither process ever holds the whole file. */
  app.get('/sessions/:sessionId/workspace/file', async (request: FastifyRequest, reply: FastifyReply) => {
    const { path, commit = null, download } = parse(FileContentQuery, request.query);
    let limit = 0;
    const part = async (offset: number) => {
      const query = { kind: 'file', path, offset, length: FILE_CHUNK_BYTES, commit } as const;
      const asked = await askWorkspace(deps, request, reply, query, {
        check: (settings) => {
          limit = settings['workspace.maxDownloadBytes'].value;
        },
      });
      return { ...asked, data: Buffer.from(asked.answer.data, 'base64') };
    };
    const { answer: file, data: first, ctx } = await part(0);
    if (file.bytes > limit) throw tooLarge(limit);
    const saved = download === '1' || !canBeShown(file.mediaType);
    if (saved) {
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
    reply.headers({ 'cache-control': 'private, no-store', 'content-length': file.bytes });
    async function* content() {
      yield first;
      for (let sent = first.length; sent < file.bytes;) {
        const { data } = await part(sent);
        // It got shorter meanwhile. The browser sees that something is missing.
        if (data.length === 0) throw new Error('the file changed while it was sent');
        const rest = data.subarray(0, file.bytes - sent);
        sent += rest.length;
        yield rest;
      }
    }
    return reply.send(Readable.from(content(), { objectMode: false }));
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
      if (request.headers['if-none-match'] === etag) return reply.code(304).send();
      const content = await store.read(trx, ctx, id);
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
      return reply.send(Buffer.from(content.buffer, content.byteOffset, content.byteLength));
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
      return reply.code(204).send();
    }),
  );
}
