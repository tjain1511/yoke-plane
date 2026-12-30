import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Artifact, type ArtifactReply, FILE_CHUNK_BYTES, type RuntimeFrame } from '@yoke/contracts';
import type { Logger } from 'pino';
import { type Place, type WorkspaceFiles, WorkspaceError } from './workspace-files.ts';

/** Where agents leave files for people. In the workspace, next to the repositories. */
export const OUTPUTS_DIRECTORY = 'outputs';
/** Tells the agent where that is. */
export const OUTPUTS_VARIABLE = 'YOKE_OUTPUTS';

const MAX_COLLECTED = 100;
const MAX_DEPTH = 6;
const RETRY_MS = 500;
const MAX_ATTEMPTS = 20;

type Offer = Omit<Extract<RuntimeFrame, { type: 'artifact.offer' }>, 'type' | 'requestId'>;
type Part = Omit<Extract<RuntimeFrame, { type: 'artifact.part' }>, 'type' | 'requestId'>;
/** Sends one file. Null: no answer, because the connection was lost or it took too long. */
export interface ArtifactChannel {
  offer: (offer: Offer) => Promise<ArtifactReply | null>;
  part: (part: Part) => Promise<ArtifactReply | null>;
  close: () => void;
}

export interface ArtifactOptions {
  files: WorkspaceFiles;
  open: () => ArtifactChannel;
  log: Logger;
}

/** Hands files over to the control plane, one after the other. */
export class ArtifactSender {
  readonly #options: ArtifactOptions;
  /** By path: how the file was when the control plane had it, or refused it. */
  readonly #settled = new Map<string, string>();
  #work: Promise<unknown> = Promise.resolve();

  constructor(options: ArtifactOptions) {
    this.#options = options;
  }

  /** What is new or changed in the directory for outputs. It never fails. */
  async collect(turnId: string, maxBytes: number, signal: AbortSignal): Promise<void> {
    const { files, log } = this.#options;
    try {
      for (const path of await this.#candidates()) {
        if (signal.aborted) break;
        const place = await files.find(path).catch(() => undefined);
        if (!place) continue;
        const about = await lstat(place.real);
        const state = `${String(about.size)}:${String(about.mtimeMs)}`;
        if (about.size > maxBytes || this.#settled.get(path) === state) continue;
        try {
          await this.keep(place, { turnId, title: null, maxBytes }, signal);
        } catch (error) {
          if (!(error instanceof WorkspaceError)) throw error;
          log.warn({ problem: error.problem }, 'a file was not kept as an artifact');
          // Later the control plane may answer again. What it refused, it would refuse again.
          if (error.problem === 'timed_out') continue;
        }
        this.#settled.set(path, state);
      }
    } catch (error) {
      if (!signal.aborted) log.error({ err: error }, 'could not collect the artifacts of the turn');
    }
  }

  async #candidates(): Promise<string[]> {
    const root = await this.#options.files.root();
    const found: string[] = [];
    const visit = async (path: string, depth: number): Promise<void> => {
      const entries = await readdir(join(root, path), { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (found.length === MAX_COLLECTED) return;
        // What the system or a tool put there for itself.
        if (entry.name.startsWith('.')) continue;
        const own = join(path, entry.name);
        if (entry.isDirectory() && depth > 0) await visit(own, depth - 1);
        else if (entry.isFile()) found.push(own);
      }
    };
    await visit(OUTPUTS_DIRECTORY, MAX_DEPTH);
    return found;
  }

  keep(
    place: Place,
    about: { turnId: string | null; title: string | null; maxBytes: number },
    signal: AbortSignal,
  ): Promise<Artifact> {
    const done = this.#work.then(() => this.#send(place, about, signal));
    this.#work = done.catch(() => undefined);
    return done;
  }

  async #send(
    place: Place,
    { turnId, title, maxBytes }: { turnId: string | null; title: string | null; maxBytes: number },
    signal: AbortSignal,
  ): Promise<Artifact> {
    const content = await this.#options.files.readWhole(place, maxBytes);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const offer: Offer = { turnId, path: place.path, title, bytes: content.length, sha256 };
    const channel = this.#options.open();
    try {
      let next: number | undefined;
      for (let failures = 0; ;) {
        const over = new WorkspaceError('timed_out', 'the control plane did not take the file in time');
        if (signal.aborted) throw over;
        const reply: ArtifactReply | null =
          next === undefined
            ? await channel.offer(offer)
            : await channel.part({
                offset: next,
                data: content.subarray(next, next + FILE_CHUNK_BYTES).toString('base64'),
              });
        // Busy: other machines hand over files at this moment.
        if (reply === null || (!reply.ok && reply.problem === 'busy')) {
          if (++failures === MAX_ATTEMPTS) throw over;
          // The other side forgets parts when the connection ends.
          next = undefined;
          await sleep(RETRY_MS, undefined, { signal }).catch(() => undefined);
          continue;
        }
        if (!reply.ok) throw new WorkspaceError(reply.problem, reply.error);
        if (reply.next === null) return reply.artifact;
        next = reply.next;
      }
    } finally {
      channel.close();
    }
  }
}
