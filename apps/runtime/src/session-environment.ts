import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { EnvironmentSet } from '@yoke/contracts';
import type { Logger } from 'pino';
import { writeAwsProfile } from './aws-profile.ts';
import {
  type CredentialEndpoint,
  type CredentialsAnswer,
  openCredentialEndpoint,
} from './credential-endpoint.ts';
import {
  type Entry,
  environmentFile,
  GIT_MARK,
  loaderScript,
  quote,
  REVISION_VARIABLE,
  withHook,
} from './environment-file.ts';
import type { Redactor } from './redactor.ts';

export interface SessionEnvironmentOptions {
  workdir: string;
  /** Of the user of the session, whose shells are told where the values are. Missing: they are not touched. */
  home?: string | undefined;
  redactor: Redactor;
  log: Logger;
  /** Asks the control plane for keys for AWS outside of a turn. Never rejects. */
  askForAws: () => Promise<CredentialsAnswer>;
  /** Where file systems in memory usually are. */
  memoryDirectories?: readonly string[];
  /** For tests without such a file system. */
  isInMemory?: (directory: string) => boolean;
}

/** The numbers of `tmpfs` and `ramfs` in Linux. */
const MEMORY_FILE_SYSTEMS = new Set([0x01021994, 0x858458f6]);
/** How long a shell waits for values that are on their way. */
const DELIVERY_LIMIT_MS = 8_000;
/** Without the control plane nobody can take a right away, so the values go after this. */
const OFFLINE_LIMIT_MS = 15 * 60_000;
const OWNER = 'environment';

type Wanted = Pick<Entry, 'value' | 'group'> & { expiresAt: number | null };

const inMemory = (directory: string): boolean => {
  try {
    return MEMORY_FILE_SYSTEMS.has(statfsSync(directory).type);
  } catch {
    return false;
  }
};

/**
 * What the whole machine has of its session, and not only its turns (ADR 0057). The values are in the memory
 * of this process, in the environment of what it starts, and in one file that only the user of the session can
 * read, on a file system in memory.
 */
export class SessionEnvironment {
  readonly #options: SessionEnvironmentOptions;
  /** Where the file is. Undefined: this machine has no file system in memory. */
  #directory: string | undefined;
  #entries = new Map<string, Entry & { expiresAt: number | null }>();
  /** The names of those that came from a connection. */
  #given: ReadonlySet<string> = new Set();
  #notices: { since: number; lines: readonly string[] } = { since: 0, lines: [] };
  /** Larger than every one before, also those of a process that ran before this one. */
  #revision = 0;
  #endpoint: CredentialEndpoint | undefined;
  #coming: { arrived: Promise<void>; arrive: () => void } | undefined;
  #offlineSince: number | undefined;
  /** One change after the other. */
  #work: Promise<void> = Promise.resolve();
  /** A control plane from before there was any of this says nothing about it. */
  #isUsed = false;
  #closed = false;

  constructor(options: SessionEnvironmentOptions) {
    this.#options = options;
  }

  /** Forgets what a process before this one left, and tells the shells of the person where to look. */
  start(): void {
    const { log, memoryDirectories, isInMemory = inMemory } = this.#options;
    const places = memoryDirectories ?? ['/dev/shm', `/run/user/${String(process.getuid?.() ?? 0)}`, '/tmp'];
    for (const place of places) {
      if (!isInMemory(place)) continue;
      try {
        this.#directory = this.#prepare(place);
        break;
      } catch (error) {
        log.warn({ err: error, place }, 'could not use a file system in memory');
      }
    }
    if (this.#directory === undefined) {
      log.warn('there is no file system in memory, so only new shells get the values of the session');
      return;
    }
    try {
      this.#write();
      this.#hookShells();
    } catch (error) {
      log.error({ err: error }, 'could not prepare the shells for the values of the session');
    }
  }

  /** For what the runtime starts outside of turns, and below the variables of a turn. */
  get variables(): Record<string, string> {
    if (!this.#isUsed) return {};
    const found: Record<string, string> = {};
    for (const { name, value, group } of this.#entries.values()) {
      if (value === undefined || (group === 'aws' && this.#hasOwnAwsConfig)) continue;
      found[name] = value;
    }
    return {
      ...found,
      [REVISION_VARIABLE]: String(this.#revision),
      // What `bash` reads when it runs a script or a command, so that it gets what was renewed since, and what
      // simpler shells read when somebody sits at them.
      ...(this.#directory !== undefined && { BASH_ENV: this.#loader, ENV: this.#loader }),
    };
  }

  /**
   * What a turn has of this: how to find the values, and how AWS programs and git ask for theirs. The values of
   * its connections come with the turn. One that it starts without must not be there from before.
   */
  get turnVariables(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.variables).filter(([name]) => !this.#given.has(name)));
  }

  /** The control plane says that values are on their way. */
  expect(): void {
    this.#isUsed = true;
    this.#offlineSince = undefined;
    if (this.#coming) return;
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    this.#coming = { arrived, arrive };
  }

  /** Resolves when the values are there, or did not come in time. */
  async ready(): Promise<void> {
    if (!this.#coming) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, DELIVERY_LIMIT_MS);
    });
    await Promise.race([this.#coming.arrived, limit]);
    clearTimeout(timer);
  }

  /** Puts exactly this in place. Resolves when that is done. */
  apply(set: EnvironmentSet): Promise<void> {
    return this.#inOrder(async () => {
      const wanted = new Map<string, Wanted>();
      for (const { name, value, expiresAt } of set.variables) {
        wanted.set(name, { value, expiresAt: expiresAt === null ? null : Date.parse(expiresAt) });
      }
      const add = (name: string, value: string, group?: Entry['group']) => {
        if (!wanted.has(name)) wanted.set(name, { value, expiresAt: null, ...(group && { group }) });
      };
      if (set.aws) {
        const config = await this.#awsConfig(set.aws.region);
        if (config !== undefined) add('AWS_CONFIG_FILE', config, 'aws');
        if (set.aws.region !== null) {
          add('AWS_REGION', set.aws.region);
          add('AWS_DEFAULT_REGION', set.aws.region);
        }
      } else this.#removeAws();
      // Somebody who configures git with the same variables means all of it.
      if (set.git && this.#directory !== undefined && !wanted.has('GIT_CONFIG_COUNT')) {
        add('GIT_CONFIG_COUNT', '1', 'git');
        add('GIT_CONFIG_KEY_0', `credential.${set.git.url}.helper`, 'git');
        add('GIT_CONFIG_VALUE_0', this.#gitHelper(set.git.username), 'git');
      }
      this.#options.redactor.add(
        OWNER,
        set.variables.map(({ value }) => value),
      );
      this.#given = new Set(set.variables.map(({ name }) => name));
      this.#change(wanted, set.notices);
      this.#coming?.arrive();
      this.#coming = undefined;
    });
  }

  /** Takes every value off the machine, such as after it slept. */
  clear(reason: string): Promise<void> {
    return this.#inOrder(() => {
      this.#removeAws();
      if (![...this.#entries.values()].some(({ value }) => value !== undefined)) return;
      this.#options.log.info({ reason }, 'removed the values of the session from the machine');
      this.#change(new Map(), []);
    });
  }

  /** Call it every few seconds. Removes what has ended, and everything when nobody could say so any more. */
  check(isConnected: boolean): void {
    const now = Date.now();
    if (isConnected) this.#offlineSince = undefined;
    else this.#offlineSince ??= now;
    if (this.#offlineSince !== undefined && now - this.#offlineSince > OFFLINE_LIMIT_MS) {
      void this.clear('the control plane was away for too long');
      return;
    }
    const isOver = ({ value, expiresAt }: { value: string | undefined; expiresAt: number | null }) =>
      value !== undefined && expiresAt !== null && expiresAt <= now;
    if (![...this.#entries.values()].some(isOver)) return;
    void this.#inOrder(() => {
      const left = [...this.#entries].filter(([, entry]) => entry.value !== undefined && !isOver(entry));
      this.#change(new Map(left), this.#notices.lines);
    });
  }

  async close(): Promise<void> {
    await this.#inOrder(() => {
      this.#closed = true;
      this.#endpoint?.close();
      this.#entries.clear();
      if (this.#directory !== undefined) rmSync(this.#directory, { recursive: true, force: true });
      this.#coming?.arrive();
    });
  }

  get #file(): string {
    return join(this.#directory ?? '', 'environment.sh');
  }
  get #awsDirectory(): string {
    return join(this.#directory ?? '', 'aws');
  }
  /** It says only where the file is, so it may be on a disk. */
  get #loader(): string {
    return join(this.#options.workdir, '.yoke', 'environment', 'load.sh');
  }
  get #hasOwnAwsConfig(): boolean {
    const { home } = this.#options;
    return home !== undefined && existsSync(join(home, '.aws', 'config'));
  }

  #inOrder(work: () => Promise<void> | void): Promise<void> {
    const done = this.#work.then(() => (this.#closed ? undefined : work()));
    this.#work = done.catch((error: unknown) => {
      // A system error names the file, never what should be in it.
      this.#options.log.error({ err: error }, 'could not change the values of the session on the machine');
    });
    return done;
  }

  #change(wanted: ReadonlyMap<string, Wanted>, notices: readonly string[]): void {
    const revision = Math.max(this.#revision + 1, Date.now());
    const entries = new Map<string, Entry & { expiresAt: number | null }>();
    for (const [name, next] of wanted) {
      const before = this.#entries.get(name);
      const since = before?.value === next.value && before ? before.since : revision;
      entries.set(name, { ...next, name, since });
    }
    for (const [name, before] of this.#entries) {
      if (entries.has(name)) continue;
      const gone = before.value === undefined ? before : { ...before, value: undefined, since: revision };
      entries.set(name, { ...gone, expiresAt: null });
    }
    if (notices.join('\n') !== this.#notices.lines.join('\n'))
      this.#notices = { since: revision, lines: notices };
    this.#entries = entries;
    this.#revision = revision;
    if (this.#directory !== undefined) this.#write();
  }

  /** Whoever reads the file has the old one or the new one, never a part. */
  #write(): void {
    const text = environmentFile(this.#revision, [...this.#entries.values()], this.#notices);
    const next = `${this.#file}.${randomUUID()}`;
    writeFileSync(next, text, { mode: 0o600, flag: 'wx' });
    renameSync(next, this.#file);
  }

  /** A directory that nobody else can look into. Its name only says which machine it is for. */
  #prepare(place: string): string {
    const uid = process.getuid?.() ?? 0;
    const machine = createHash('sha256').update(this.#options.workdir).digest('hex').slice(0, 12);
    const directory = join(place, `yoke-${String(uid)}-${machine}`);
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    // Somebody else may have made it first, to read along.
    const found = lstatSync(directory);
    if (!found.isDirectory() || found.uid !== uid) throw new Error('the directory belongs to somebody else');
    chmodSync(directory, 0o700);
    for (const left of ['environment.sh', 'aws'])
      rmSync(join(directory, left), { recursive: true, force: true });
    this.#revision = Date.now();
    return directory;
  }

  #hookShells(): void {
    const { home, workdir, log } = this.#options;
    mkdirSync(join(workdir, '.yoke', 'environment'), { recursive: true });
    writeFileSync(this.#loader, loaderScript(this.#file), { mode: 0o600 });
    if (home === undefined) return;
    // `bash` reads only the first of these at a login.
    const logins = ['.bash_profile', '.bash_login', '.profile'];
    const login = logins.find((name) => existsSync(join(home, name))) ?? '.profile';
    for (const name of ['.bashrc', login, '.zshenv']) {
      const path = join(home, name);
      try {
        const content = existsSync(path) ? readFileSync(path, 'utf8') : '';
        const next = withHook(content, this.#loader);
        // Written in place, so that a link of the person stays one.
        if (next !== content) writeFileSync(path, next);
      } catch (error) {
        log.warn({ err: error, name }, 'could not add the values of the session to a file of the shell');
      }
    }
  }

  /** Git asks the file, so that a program that runs for days uses the token that counts now. */
  #gitHelper(username: string): string {
    const answer = `printf 'username=%s\\npassword=%s\\n' ${quote(username)} "$GITHUB_TOKEN"`;
    return `!${GIT_MARK}() { test "$1" = get || return 0; . ${quote(this.#file)}; test -z "$GITHUB_TOKEN" || ${answer}; }; ${GIT_MARK}`;
  }

  /** A profile for AWS programs, which holds no key: they get current ones from the runtime at every use. */
  async #awsConfig(region: string | null): Promise<string | undefined> {
    if (this.#directory === undefined) return undefined;
    this.#endpoint ??= await openCredentialEndpoint({ aws: true, ask: () => this.#options.askForAws() });
    const { token, env } = this.#endpoint;
    const { AWS_CONTAINER_CREDENTIALS_FULL_URI: url = '' } = env;
    this.#options.redactor.add(OWNER, [token]);
    await writeAwsProfile(this.#awsDirectory, { region: region ?? undefined, endpoint: { url, token } });
    return join(this.#awsDirectory, 'config');
  }

  #removeAws(): void {
    this.#endpoint?.close();
    this.#endpoint = undefined;
    if (this.#directory !== undefined) rmSync(this.#awsDirectory, { recursive: true, force: true });
  }
}
