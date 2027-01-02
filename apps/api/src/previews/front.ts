import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  MAX_ARTIFACT_BYTES,
  PREVIEW_SANDBOX,
  previewPolicy,
  type PreviewNetwork,
  preparePage,
  WorkspacePath,
} from '@yoke/contracts';
import {
  findArtifactAt,
  getArtifact,
  getMembershipRole,
  getSession,
  isWebSessionLive,
  withTenant,
} from '@yoke/db';
import { type Actor, canAccessSession, isPage, pageTypeOf } from '@yoke/domain';
import type { FastifyBaseLogger } from 'fastify';
import { messagePage } from '../access/page-messages.ts';
import type { SessionKeys } from '../auth/keys.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError } from '../http/errors.ts';
import { type ByteRange, describeRange, rangeOf } from '../http/ranges.ts';
import type { Action } from '../http/tenant.ts';
import { loadSettings } from '../settings.ts';
import { askInTenant, readMachineFile, settingsOf, waitForAnswer, type WorkspaceDeps } from '../workspace.ts';
import { openPreview, type PreviewClaims, sealPreview } from './token.ts';

/** The one name below the address for pages that shows files. No page of a port can have it. */
export const PREVIEW_LABEL = 'previews';
/** Long enough to load what a page asks for late. Every request looks at the rights again anyway. */
const PREVIEW_MS = 15 * 60_000;
/** It is part of every address and of the rules of the page, so it cannot have any length. */
const MAX_PATH = 1_000;

const GONE = {
  title: 'This preview is over',
  text: 'It works for some minutes, for the person who opened it. Open the file again in the session.',
};
const NOTHING = { title: 'There is no such file', text: 'The page asks for a file that is not next to it.' };
const TOO_LARGE = { title: 'This is too large to show', text: 'Download it to open it on your computer.' };

type Deps = WorkspaceDeps & Pick<ApiDependencies, 'artifacts'>;

/** Undefined: this installation has no address for pages. */
export function previewOrigin({ YOKE_PORTS_URL: base }: Deps['config']): string | undefined {
  if (base === undefined) return undefined;
  const { protocol, host } = new URL(base);
  return `${protocol}//${PREVIEW_LABEL}.${host}`;
}

const pathOf = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** The address of a file for one person. Null when there can be none. */
export function previewAddress(
  { config, clock }: Pick<Deps, 'config' | 'clock'>,
  { preview: key }: Pick<SessionKeys, 'preview'>,
  { path, ...claims }: Omit<PreviewClaims, 'expiresAt'> & { path: string },
): { url: string | null; expiresAt: string } {
  const origin = previewOrigin(config);
  const expiresAt = new Date(clock.now().getTime() + PREVIEW_MS).toISOString();
  if (origin === undefined || path.length > MAX_PATH) return { url: null, expiresAt };
  const token = sealPreview(key, { ...claims, expiresAt });
  return { url: `${origin}/v/${token}/${pathOf(posix.basename(path))}`, expiresAt };
}

interface Found {
  bytes: number;
  range: ByteRange | 'unsatisfiable' | null;
  content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
}

/**
 * Shows files of a session as pages, at an address that the product never has (ADR 0048). No cookie is
 * read or set. What lets somebody in is in the address, and is good for one file and what is beside it.
 */
export class PreviewFront {
  readonly #deps: Deps;
  readonly #key: Uint8Array;
  readonly #log: FastifyBaseLogger;

  constructor(deps: Deps, { preview }: Pick<SessionKeys, 'preview'>, log: FastifyBaseLogger) {
    this.#deps = deps;
    this.#key = preview;
    this.#log = log;
  }

  async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    const [, token = '', wanted = ''] = /^\/v\/([\w-]+)\/([^?#]*)/.exec(request.url ?? '') ?? [];
    const claims = openPreview(this.#key, token, this.#deps.clock.now());
    const actor = claims && (await this.#actorOf(claims));
    if (!claims || !actor) {
      messagePage(response, 404, GONE);
      return;
    }
    try {
      await this.#show({ claims, actor, token, wanted }, request, response);
    } catch (error) {
      if (response.headersSent) response.destroy();
      else if (error instanceof ApiError) {
        const isLarge = (error.details as { problem?: string } | undefined)?.problem === 'too_large';
        messagePage(response, isLarge ? 413 : 404, isLarge ? TOO_LARGE : NOTHING);
      } else throw error;
    }
  }

  /** The person, while they are signed in and may still see the session. Asked for every request. */
  async #actorOf(claims: PreviewClaims): Promise<Actor | undefined> {
    const { db, clock } = this.#deps;
    const { organizationId, userId, webSessionId, sessionId, target } = claims;
    if (!(await isWebSessionLive(db, { webSessionId, now: clock.now() }))) return undefined;
    const role = await getMembershipRole(db, { organizationId, userId });
    if (!role) return undefined;
    const session = await withTenant(db, { organizationId }, (trx) =>
      getSession(trx, { organizationId }, sessionId),
    );
    const actor = { userId, role };
    const needs = target.kind === 'file' ? 'workspace.read' : false;
    return session && canAccessSession(actor, session, needs) ? actor : undefined;
  }

  async #show(
    { claims, actor, token, wanted }: { claims: PreviewClaims; actor: Actor; token: string; wanted: string },
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const { config } = this.#deps;
    const own = await this.#pathOf(claims);
    const path = own === undefined ? undefined : pathWanted(own, wanted);
    if (path === undefined) {
      messagePage(response, 404, NOTHING);
      return;
    }
    const type = pageTypeOf(path);
    // Files of the machine that no page can show are none of its business, and an address can leak.
    if (type === null && claims.target.kind === 'file') {
      messagePage(response, 404, NOTHING);
      return;
    }
    const isDocument = isPage(path);
    const { network, limit } = await this.#rules(claims);
    const gone = new AbortController();
    response.once('close', () => {
      gone.abort();
    });
    const found = await this.#find(
      { claims, actor, path },
      {
        // The page is changed on its way, so a part of it would be wrong.
        range: isDocument ? undefined : request.headers.range,
        limit: isDocument ? Math.min(limit, MAX_ARTIFACT_BYTES) : limit,
        signal: gone.signal,
      },
    );
    if (!found) {
      messagePage(response, 404, NOTHING);
      return;
    }
    const folder = `${previewOrigin(config) ?? ''}/v/${token}/`;
    const policy = [
      previewPolicy({ network, folder }),
      `frame-ancestors ${new URL(config.YOKE_PUBLIC_URL).origin}`,
      // Also in a tab of its own: then nothing else takes its origin away.
      `sandbox ${PREVIEW_SANDBOX}`,
    ].join('; ');
    const headers: OutgoingHttpHeaders = {
      'content-type': type ?? 'application/octet-stream',
      ...(type === null && { 'content-disposition': 'attachment' }),
      'content-security-policy': policy,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=()',
      // A page without an origin is a stranger to its own files. Whoever has the address may read them.
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
    };
    if (isDocument) {
      const parts: Uint8Array[] = [];
      for await (const part of found.content) parts.push(part);
      const body = Buffer.from(preparePage(Buffer.concat(parts).toString('utf8')));
      response.writeHead(200, { ...headers, 'content-length': body.length });
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    const { status, headers: about } = describeRange(found.range, found.bytes);
    response.writeHead(status, { ...headers, ...about });
    if (request.method === 'HEAD' || status === 416) {
      response.end();
      return;
    }
    await pipeline(Readable.from(found.content, { objectMode: false }), response).catch((error: unknown) => {
      // Players hang up as soon as somebody seeks.
      if (!gone.signal.aborted) this.#log.warn({ err: error }, 'a file of a preview was cut off');
    });
  }

  /** Where the shown file is. Undefined when it is not kept any more. */
  async #pathOf({ organizationId, sessionId, target }: PreviewClaims): Promise<string | undefined> {
    if (target.kind === 'file') return target.path;
    const tenant = { organizationId };
    const artifact = await withTenant(this.#deps.db, tenant, (trx) =>
      getArtifact(trx, tenant, { id: target.artifactId, sessionId }),
    );
    return artifact?.path;
  }

  async #rules({
    organizationId,
    sessionId,
  }: PreviewClaims): Promise<{ network: PreviewNetwork; limit: number }> {
    const { db, config } = this.#deps;
    const tenant = { organizationId };
    return withTenant(db, tenant, async (trx) => {
      const session = await getSession(trx, tenant, sessionId);
      // Deleted a moment ago. What it shows is asked for after this, and is not found.
      const settings = session
        ? await settingsOf(trx, tenant, config, session)
        : await loadSettings(trx, tenant, config);
      return {
        network: settings['workspace.previewNetwork'].value,
        limit: settings['workspace.maxDownloadBytes'].value,
      };
    });
  }

  async #find(
    { claims, actor, path }: { claims: PreviewClaims; actor: Actor; path: string },
    { range: header, limit, signal }: { range: string | undefined; limit: number; signal: AbortSignal },
  ): Promise<Found | undefined> {
    const { db, artifacts: store, clock } = this.#deps;
    const { organizationId, sessionId, target } = claims;
    const ctx = { organizationId, userId: actor.userId, role: actor.role };
    if (target.kind === 'artifact') {
      return withTenant(db, ctx, async (trx) => {
        const found = await findArtifactAt(trx, ctx, { sessionId, path });
        if (!found || found.deleted) return undefined;
        const { id, bytes } = found.artifact;
        const range = rangeOf(header, bytes);
        if (range === 'unsatisfiable') return { bytes, range, content: [] };
        const part = range && { offset: range.start, length: range.end - range.start + 1 };
        const content = await store.read(trx, ctx, id, part ?? undefined);
        return content && { bytes, range, content: [content] };
      });
    }
    const { file, range, content } = await readMachineFile(
      async (query) => {
        const asked = await withTenant(db, ctx, (trx) => {
          const action: Action = { trx, ctx, now: clock.now() };
          return askInTenant(this.#deps, action, sessionId, query);
        });
        return waitForAnswer(this.#deps, asked, query, signal);
      },
      { path, commit: target.commit, range: header, limit: () => limit },
    );
    return { bytes: file.bytes, range, content };
  }
}

/** A file in the folder of the page or below it. Undefined for everything else that an address can say. */
function pathWanted(own: string, wanted: string): string | undefined {
  let name: string;
  try {
    name = decodeURIComponent(wanted);
  } catch {
    return undefined;
  }
  const folder = posix.dirname(own);
  const path = WorkspacePath.min(1).safeParse(folder === '.' ? name : `${folder}/${name}`);
  if (!path.success || name === '') return undefined;
  if (path.data === own) return own;
  // A picture has nothing beside it. What begins with a dot is hidden for a reason.
  if (!isPage(own) || name.split('/').some((part) => part.startsWith('.'))) return undefined;
  return path.data;
}
