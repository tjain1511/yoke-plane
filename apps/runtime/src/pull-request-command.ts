import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { PullRequest, PullRequestAnswer, PullRequestAsk, RepositoryChanges } from '@yoke/contracts';
import type { CommandCall, CommandResult } from './agent-commands.ts';

// `gh pr create` and its relatives, without the program of the vendor and without a login on the machine. It
// takes what agents write by habit and says plainly what it cannot do.

/** The repository that the command is about. */
export interface CommandTarget {
  fullName: string;
  /** Of all repositories of the session. */
  names: readonly string[];
  url: string;
  /** Reads the repository as it is now. */
  changes: () => Promise<RepositoryChanges>;
}

type Options = NonNullable<ParseArgsConfig['options']>;
const text = (short?: string) => ({ type: 'string', ...(short && { short }) }) as const;
const flag = (short?: string) => ({ type: 'boolean', ...(short && { short }) }) as const;

interface Dialect {
  /** The subcommand: `gh pr`, `glab mr`. */
  noun: string;
  name: string;
  example: string;
  create: Options;
  /** What an option of `create` means here, by its name there. */
  means: Record<string, 'title' | 'body' | 'bodyFile' | 'base' | 'head' | 'draft' | 'repo'>;
  /** Taken without a word: they change nothing here. */
  silent: readonly string[];
}

const GH: Dialect = {
  noun: 'pr',
  name: 'pull request',
  example: 'gh pr create --title "…" --body "…"',
  create: {
    ...{ title: text('t'), body: text('b'), 'body-file': text('F'), base: text('B'), head: text('H') },
    ...{ draft: flag('d'), fill: flag('f'), 'fill-first': flag(), 'fill-verbose': flag(), repo: text('R') },
    ...{ web: flag('w'), editor: flag('e'), 'no-maintainer-edit': flag(), assignee: text('a') },
    ...{ label: text('l'), reviewer: text('r'), milestone: text('m'), project: text('p') },
    ...{ template: text('T'), 'dry-run': flag() },
  },
  means: {
    ...{ title: 'title', body: 'body', 'body-file': 'bodyFile', base: 'base', head: 'head' },
    ...{ draft: 'draft', repo: 'repo' },
  },
  silent: ['fill', 'fill-first', 'fill-verbose', 'no-maintainer-edit'],
};
const GLAB: Dialect = {
  noun: 'mr',
  name: 'merge request',
  example: 'glab mr create --title "…" --description "…"',
  create: {
    ...{ title: text('t'), description: text('d'), 'description-file': text('F') },
    ...{ 'target-branch': text('b'), 'source-branch': text('s'), draft: flag(), wip: flag() },
    ...{ fill: flag('f'), yes: flag('y'), push: flag(), repo: text('R'), web: flag('w') },
    ...{ 'remove-source-branch': flag(), 'squash-before-merge': flag(), assignee: text('a') },
    ...{ label: text('l'), reviewer: text(), milestone: text('m'), 'no-editor': flag() },
  },
  means: {
    ...{ title: 'title', description: 'body', 'description-file': 'bodyFile', draft: 'draft' },
    ...{ 'target-branch': 'base', 'source-branch': 'head', wip: 'draft', repo: 'repo' },
  },
  silent: ['fill', 'yes', 'push', 'no-editor'],
};
const dialectOf = (command: string): Dialect | undefined =>
  command === 'gh' ? GH : command === 'glab' ? GLAB : undefined;

/** The name of the command for a host, and how to open a pull request with it. */
export const commandFor = (host: 'github' | 'gitlab') => {
  const { example, name } = host === 'gitlab' ? GLAB : GH;
  return { command: host === 'gitlab' ? 'glab' : 'gh', example, name };
};

/** The fields of `--json`, by the names that `gh` has for them. */
const fieldsOf = (pullRequest: PullRequest): Record<string, string | number | boolean | undefined> => ({
  number: pullRequest.number,
  url: pullRequest.url,
  title: pullRequest.title,
  state: pullRequest.state.toUpperCase(),
  isDraft: pullRequest.draft,
  headRefName: pullRequest.head,
  baseRefName: pullRequest.base,
});

class UsageError extends Error {}

const done = (stdout: string, stderr = ''): CommandResult => ({ code: 0, stdout, stderr });
const failed = (command: string, why: string, code = 1): CommandResult => ({
  code,
  stdout: '',
  stderr: `${command}: ${why}\n`,
});

/** Carries out one call. Never rejects. */
export async function runPullRequestCommand(
  call: CommandCall,
  target: CommandTarget,
  ask: (ask: PullRequestAsk) => Promise<PullRequestAnswer>,
): Promise<CommandResult> {
  const { command, args } = call;
  const dialect = dialectOf(command);
  if (!dialect) return failed(command, 'there is no such command');
  const { noun, name, example } = dialect;
  const hint = `${command}: the command of this session only knows \`${command} ${noun} create\`, \`view\`, \`list\` and \`status\`, for the ${name} of ${target.fullName}. Use git for everything else.`;
  const [first = '', second = '', ...rest] = args;
  try {
    if (first === '--version' || first === 'version') {
      return done(`${command} of this session, for the ${name} of ${target.fullName}\n`);
    }
    if (first === 'auth' && second === 'status') {
      return done(
        `Signed in to ${target.fullName} with the git account of this session. No login is needed.\n`,
      );
    }
    if (first === 'repo' && second === 'view' && rest.length === 0) {
      return done(`${target.fullName}\n${target.url}\n`);
    }
    if (first !== noun) return { other: true, hint };
    if (args.includes('--help') || args.includes('-h') || second === '') {
      return done(`${hint}\n\n  git push -u origin HEAD\n  ${example}\n`);
    }
    if (second === 'create' || second === 'new') return await create(call, dialect, rest, target, ask);
    if (['view', 'list', 'ls', 'status', 'checks'].includes(second)) {
      return await view(command, dialect, second, rest, target, ask);
    }
    return { other: true, hint };
  } catch (error) {
    if (error instanceof UsageError) return failed(command, error.message, 2);
    const isUsage = String((error as NodeJS.ErrnoException).code).startsWith('ERR_PARSE_ARGS');
    return failed(command, error instanceof Error ? error.message : 'it failed', isUsage ? 2 : 1);
  }
}

async function create(
  { command, cwd, stdin }: CommandCall,
  { create: options, means, silent, name }: Dialect,
  args: string[],
  target: CommandTarget,
  ask: (ask: PullRequestAsk) => Promise<PullRequestAnswer>,
): Promise<CommandResult> {
  const { values } = parseArgs({ args, options, allowPositionals: true });
  const given: Partial<Record<Dialect['means'][string], string | boolean>> = {};
  const ignored: string[] = [];
  for (const [option, value] of Object.entries(values)) {
    const meaning = means[option];
    if (meaning) given[meaning] = value as string | boolean;
    else if (!silent.includes(option)) ignored.push(`--${option}`);
  }
  const word = (key: keyof typeof given) => {
    const value = given[key];
    return typeof value === 'string' ? value : undefined;
  };
  if (values['dry-run']) throw new UsageError('--dry-run is not supported here');
  requireSame(word('repo'), target);
  const changes = await target.changes();
  const head = word('head')?.replace(/^.*:/, '');
  if (head !== undefined && head !== changes.branch) {
    throw new UsageError(`check out ${head} first: the ${name} is opened from the current branch`);
  }
  const file = word('bodyFile');
  const body = file === undefined ? word('body') : await readBody(file, cwd, stdin);
  const title = word('title');
  const answer = await ask({
    kind: 'create',
    ...(title !== undefined && { title }),
    ...(body !== undefined && { body }),
    // Without the option, the settings say.
    ...(given.draft === true && { draft: true }),
    base: word('base') ?? null,
    changes,
  });
  if (!answer.ok) return failed(command, answer.error);
  const { pullRequest, created } = answer;
  if (!pullRequest) return failed(command, `the host opened no ${name}`);
  const what = `${pullRequest.draft ? 'draft ' : ''}${name} #${String(pullRequest.number)}`;
  const notes = [
    created
      ? `Opened the ${what}: ${pullRequest.title}`
      : `The ${what} is open already for this branch. Pushed commits are part of it.`,
    ...(ignored.length > 0 ? [`Not supported here, and left out: ${ignored.join(', ')}`] : []),
  ];
  return done(`${pullRequest.url}\n`, `${notes.join('\n')}\n`);
}

const readBody = async (file: string, cwd: string, stdin: string | null): Promise<string> =>
  file === '-' ? (stdin ?? '') : readFile(resolve(cwd, file), 'utf8');

const isNamed = (repo: string, fullName: string): boolean => {
  const name = repo.replace(/\.git$/, '').toLowerCase();
  const wanted = fullName.toLowerCase();
  return name === wanted || name.endsWith(`/${wanted}`);
};

/** The one of the session that `--repo` names, which works from every directory. */
export function repositoryNamed<Named extends { fullName: string }>(
  { args }: CommandCall,
  repositories: readonly Named[],
): Named | undefined {
  const at = args.findIndex((arg) => /^(-R|--repo)(=|$)/.test(arg));
  const repo = args[at]?.includes('=') ? args[at].replace(/^[^=]*=/, '') : args[at + 1];
  if (at < 0 || repo === undefined) return undefined;
  return repositories.find(({ fullName }) => isNamed(repo, fullName));
}

/** Another repository is not in reach of the session. */
function requireSame(repo: string | undefined, { fullName, names }: CommandTarget): void {
  if (repo !== undefined && !isNamed(repo, fullName)) {
    throw new UsageError(`this session works in ${names.join(', ')} only`);
  }
}

async function view(
  command: string,
  { name }: Dialect,
  verb: string,
  args: string[],
  { fullName }: CommandTarget,
  ask: (ask: PullRequestAsk) => Promise<PullRequestAnswer>,
): Promise<CommandResult> {
  // What else is asked for, such as a filter of a list, changes nothing: there is one at most.
  const options = { json: text(), jq: text('q') };
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true, strict: false });
  const answer = await ask({ kind: 'view' });
  if (!answer.ok) return failed(command, answer.error);
  const { pullRequest } = answer;
  const isList = verb === 'list' || verb === 'ls';
  const wanted = positionals[0]?.match(/^(?:https?:.*\/)?#?(\d+)$/)?.[1];
  if (pullRequest && wanted !== undefined && !isList && Number(wanted) !== pullRequest.number) {
    return failed(
      command,
      `only #${String(pullRequest.number)}, the ${name} of this session, can be seen here`,
    );
  }
  if (!pullRequest && !isList) {
    return failed(command, `this session has no ${name} yet, and others of ${fullName} cannot be seen here`);
  }
  // The repository may have many. An agent must not take an empty list for all of them.
  const note = isList
    ? `${pullRequest ? '' : `This session has no ${name} yet. `}Others of ${fullName} are not listed here.\n`
    : '';
  const { json, jq } = values;
  if (json === undefined || typeof json !== 'string') {
    if (!pullRequest) return done('', note);
    return done(isList ? row(pullRequest) : describe(pullRequest), note);
  }
  const all = pullRequest ? fieldsOf(pullRequest) : {};
  const names = json.split(',').map((field) => field.trim());
  const unknown = names.filter((field) => pullRequest && !Object.hasOwn(all, field));
  if (unknown.length > 0) {
    throw new UsageError(
      `unknown JSON field ${unknown.join(', ')}; there are ${Object.keys(all).join(', ')}`,
    );
  }
  const chosen = Object.fromEntries(names.map((field) => [field, all[field]]));
  if (typeof jq === 'string') {
    const field = (isList ? /^\.\[(?:0?)\]\.(\w+)$/ : /^\.(\w+)$/).exec(jq)?.[1];
    if (field === undefined) throw new UsageError('--jq only takes the name of a field here, such as .url');
    return done(pullRequest ? `${String(chosen[field])}\n` : '', note);
  }
  return done(`${JSON.stringify(isList ? (pullRequest ? [chosen] : []) : chosen)}\n`, note);
}

const stateOf = ({ state, draft }: PullRequest): string => (draft && state === 'open' ? 'draft' : state);
const row = (pullRequest: PullRequest): string =>
  `${[String(pullRequest.number), pullRequest.title, pullRequest.head, stateOf(pullRequest)].join('\t')}\n`;
const describe = (pullRequest: PullRequest): string =>
  [
    `title:\t${pullRequest.title}`,
    `state:\t${stateOf(pullRequest)}`,
    `number:\t${String(pullRequest.number)}`,
    `url:\t${pullRequest.url}`,
    `branches:\t${pullRequest.head} into ${pullRequest.base}`,
    `checks:\t${pullRequest.checks ?? 'none'}`,
    '',
  ].join('\n');
