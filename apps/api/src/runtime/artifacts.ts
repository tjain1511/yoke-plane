import { createHash } from 'node:crypto';
import { type Artifact, type ArtifactReply, FILE_CHUNK_BYTES, type RuntimeFrame } from '@yoke/contracts';
import {
  appendEvent,
  artifactUsage,
  findArtifactAt,
  getSession,
  getTurn,
  lockSession,
  renameArtifact,
  type RuntimeBinding,
  saveArtifact,
  type Trx,
  withTenant,
} from '@yoke/db';
import { FILE_HEAD_BYTES, fileTypeOf } from '@yoke/domain';
import { settingsOf } from '../workspace.ts';
import type { RuntimeDeps } from './connection.ts';

type Offer = Extract<RuntimeFrame, { type: 'artifact.offer' }>;
type Part = Extract<RuntimeFrame, { type: 'artifact.part' }>;
type Refused = Extract<ArtifactReply, { ok: false }>;
type Deps = Pick<RuntimeDeps, 'db' | 'clock' | 'config' | 'artifacts'>;

/** Files that this process puts together in memory at once, of all machines. */
const MAX_AT_ONCE = 8;
/** One session cannot fill the list without end, even with empty files. */
const MAX_ARTIFACTS = 500;
let receiving = 0;

const refuse = (problem: Refused['problem'], error: string): Refused => ({ ok: false, problem, error });

/** Takes the files that one machine hands over, one at a time. */
export class ArtifactReceiver {
  readonly #deps: Deps;
  readonly #binding: RuntimeBinding;
  #file: { offer: Offer; content: Buffer; received: number } | undefined;

  constructor(deps: Deps, binding: RuntimeBinding) {
    this.#deps = deps;
    this.#binding = binding;
  }

  async offer(offer: Offer): Promise<ArtifactReply> {
    this.close();
    const { db } = this.#deps;
    const answer = await withTenant(db, this.#binding, (trx) => this.#consider(trx, offer));
    if (answer) return answer;
    if (offer.bytes === 0) return this.#save(offer, Buffer.alloc(0));
    if (receiving >= MAX_AT_ONCE) return refuse('busy', 'too many files arrive at once');
    receiving++;
    this.#file = { offer, content: Buffer.alloc(offer.bytes), received: 0 };
    return { ok: true, next: 0, artifact: null };
  }

  async part({ requestId, offset, data }: Part): Promise<ArtifactReply> {
    const file = this.#file;
    if (file?.offer.requestId !== requestId) return refuse('failed', 'this file was not offered');
    const bytes = Buffer.from(data, 'base64');
    const fits = bytes.length > 0 && bytes.length <= FILE_CHUNK_BYTES;
    if (offset !== file.received || !fits || offset + bytes.length > file.content.length) {
      this.close();
      return refuse('failed', 'a part of the file does not fit');
    }
    bytes.copy(file.content, offset);
    file.received += bytes.length;
    if (file.received < file.content.length) return { ok: true, next: file.received, artifact: null };
    this.close();
    if (createHash('sha256').update(file.content).digest('hex') !== file.offer.sha256) {
      return refuse('failed', 'the file arrived damaged');
    }
    return this.#save(file.offer, file.content);
  }

  /** Forgets what arrived of a file. */
  close(): void {
    if (this.#file) receiving--;
    this.#file = undefined;
  }

  /** Undefined: its bytes are wanted. */
  async #consider(trx: Trx, offer: Offer): Promise<ArtifactReply | undefined> {
    const { config, clock } = this.#deps;
    const { sessionId } = this.#binding;
    const session = await getSession(trx, this.#binding, sessionId);
    if (!session) throw new Error('the session of the machine is gone');
    const settings = await settingsOf(trx, this.#binding, config, session);
    if (!settings['workspace.artifactsEnabled'].value) {
      return refuse('turned_off', 'artifacts are turned off in the settings');
    }
    const limit = settings['workspace.maxArtifactBytes'].value;
    if (offer.bytes > limit) return refuse('too_large', `a file may have at most ${String(limit)} bytes`);
    const before = await findArtifactAt(trx, this.#binding, { sessionId, path: offer.path });
    if (before && before.artifact.sha256 === offer.sha256) {
      const { title } = offer;
      if (!before.deleted) {
        const artifact =
          title === null || title === before.artifact.title
            ? before.artifact
            : await renameArtifact(trx, this.#binding, { id: before.artifact.id, title, now: clock.now() });
        return { ok: true, next: null, artifact };
      }
      // It still lies in the folder. Only somebody who asks for it by name gets it back.
      if (title === null) return refuse('not_allowed', 'somebody deleted this artifact');
    }
    const { bytes, count } = await artifactUsage(trx, this.#binding, sessionId);
    const replaced = before && !before.deleted ? before.artifact.bytes : 0;
    const room = settings['workspace.maxArtifactBytesPerSession'].value;
    if (bytes - replaced + offer.bytes > room || (!before && count >= MAX_ARTIFACTS)) {
      return refuse('full', 'the session has no more room for artifacts; delete some first');
    }
    return undefined;
  }

  #save(offer: Offer, content: Buffer): Promise<ArtifactReply> {
    const { db, clock, artifacts: store } = this.#deps;
    const binding = this.#binding;
    const { sessionId } = binding;
    return withTenant(db, binding, async (trx): Promise<ArtifactReply> => {
      await lockSession(trx, binding, sessionId);
      // Something may have changed while it arrived.
      const answer = await this.#consider(trx, offer);
      if (answer) return answer;
      const turn = offer.turnId === null ? undefined : await getTurn(trx, binding, offer.turnId);
      const before = await findArtifactAt(trx, binding, { sessionId, path: offer.path });
      const artifact: Artifact = await saveArtifact(trx, binding, store, {
        ...{ sessionId, path: offer.path, sha256: offer.sha256, content, now: clock.now() },
        ...fileTypeOf(offer.path, content.subarray(0, FILE_HEAD_BYTES)),
        // A newer version keeps the title that the agent gave it.
        title: offer.title ?? before?.artifact.title ?? nameOf(offer.path),
      });
      await appendEvent(trx, binding, {
        sessionId,
        event: {
          v: 1,
          type: 'artifact.saved',
          turnId: turn?.sessionId === sessionId ? turn.id : null,
          artifact,
        },
      });
      return { ok: true, next: null, artifact };
    });
  }
}

const nameOf = (path: string): string => (path.split('/').at(-1) ?? path).trim().slice(0, 200) || 'File';
