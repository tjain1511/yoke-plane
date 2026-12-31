import {
  type Artifact,
  type ComparedFile,
  type DirectoryEntry,
  FILE_CHUNK_BYTES,
  type FileKind,
  type GitMark,
  MAX_DIRECTORY_PAGE,
  type Session,
  type SessionOutputs,
  type WorkspaceAnswer,
  type WorkspaceCommit,
  type WorkspaceOverview,
  type WorkspaceProblem,
  WorkspaceQuery,
} from '@yoke/contracts';
import type { WorkspaceUrls } from '../api/workspace.ts';
import { SESSION_IDS, timestamps, USER_ID } from './demo-data.ts';
import { DEMO_IMAGE } from './demo-images.ts';
import { DEMO_PREVIEWS } from './demo-previews.ts';

// The workspace of every session of the demo: the repository `web`, in which the agent began an export.

const REPOSITORY = 'web';
const BRANCH = 'yoke/1f0c2a9b-csv-export';
const HOUR = 3_600_000;
const id = (number: number) => `00000000-0000-4000-8041-${String(number).padStart(12, '0')}`;
const commitId = (number: number) => String(number).padStart(2, '0').repeat(20);

interface DemoFile {
  text: string;
  kind?: FileKind;
  mediaType?: string;
  mark?: GitMark;
  /** Says how large it is, when that is not what `text` has. */
  bytes?: number;
}

const CSV = `import type { Column, Row } from './rows.ts';

const SEPARATOR = ',';
/** Quoted when a reader would otherwise take it for more than one field. */
const NEEDS_QUOTES = /[",\\n]/;

function field(value: string | number | null): string {
  const text = value === null ? '' : String(value);
  return NEEDS_QUOTES.test(text) ? \`"\${text.replaceAll('"', '""')}"\` : text;
}

/** One line for the names of the columns, and one for each row. */
export function toCsv(rows: readonly Row[], columns: readonly Column[]): string {
  const lines = [columns.map(({ title }) => field(title))];
  for (const row of rows) {
    lines.push(columns.map(({ key }) => field(row[key] ?? null)));
  }
  return lines.map((line) => line.join(SEPARATOR)).join('\\n');
}
`;

const REPORT = `import { toCsv } from './csv.ts';
import { byDate, type Row } from './rows.ts';

export type Format = 'csv' | 'json';

export function report(rows: Row[], format: Format) {
  const sorted = rows.toSorted(byDate);
  if (format === 'csv') return toCsv(sorted, COLUMNS);

  return JSON.stringify(sorted, null, 2);
}
`;

const README = `# Web

The website, and the reports that people download from it.

## Reports

| Format | Since | For |
| --- | --- | --- |
| JSON | 1.0 | programs |
| CSV | 2.4 | spreadsheets |

\`\`\`sh
pnpm report --format csv > report.csv
\`\`\`

- Dates are in UTC.
- Empty fields stay empty.
`;

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160">
  <rect width="320" height="160" rx="16" fill="#0f766e"/>
  <circle cx="80" cy="80" r="36" fill="#f0fdfa"/>
  <rect x="140" y="58" width="132" height="14" rx="7" fill="#f0fdfa"/>
  <rect x="140" y="88" width="92" height="14" rx="7" fill="#99f6e4"/>
</svg>
`;

const FILES: Record<string, DemoFile> = {
  'web/README.md': { text: README, kind: 'markdown', mediaType: 'text/markdown', mark: 'modified' },
  'web/package.json': {
    text: '{\n  "name": "web",\n  "type": "module",\n  "scripts": {\n    "report": "node src/export/report.ts"\n  }\n}\n',
    mark: 'modified',
  },
  'web/.gitignore': { text: 'node_modules\ndist\n' },
  'web/public/logo.svg': { text: LOGO },
  'web/public/photo.png': { text: '', kind: 'image', mediaType: 'image/png', bytes: 48_213 },
  'web/src/export/csv.ts': { text: CSV },
  'web/src/export/report.ts': { text: REPORT, mark: 'modified' },
  'web/src/export/rows.ts': {
    text: 'export interface Row {\n  date: string;\n  [key: string]: string | number | null;\n}\n\nexport const byDate = (a: Row, b: Row) => a.date.localeCompare(b.date);\n',
    mark: 'untracked',
  },
  'web/src/index.ts': { text: "export { report } from './export/report.ts';\n" },
  'web/data/rows.csv': {
    text: Array.from({ length: 9_000 }, (_, row) => `2026-01-01,row ${String(row)},${String(row * 7)}`).join(
      '\n',
    ),
    bytes: 24_117_248,
  },
  'web/data/archive.zip': { text: '', kind: 'binary', mediaType: 'application/zip', bytes: 3_145_728 },
  'web/node_modules/left/index.js': { text: 'module.exports = {};\n' },
  'outputs/summary.md': {
    text: '# Summary\n\nThe report can be exported as CSV. **Two tests** cover quotes and empty fields.\n',
    kind: 'markdown',
    mediaType: 'text/markdown',
  },
};
/** Enough of them for a second page. */
const MANY = 620;
for (let one = 1; one <= MANY; one++) {
  FILES[`web/fixtures/case-${String(one).padStart(3, '0')}.json`] = { text: `{ "case": ${String(one)} }\n` };
}

const isIgnored = (path: string) => path.startsWith('web/node_modules');

const DELETED: DirectoryEntry = {
  ...{ name: 'dump.sh', kind: 'file', bytes: null, modifiedAt: null, mark: 'deleted' },
  ...{ ignored: false, repository: false },
};

const compared = (
  path: string,
  change: ComparedFile['change'],
  [additions, deletions]: [number, number],
  more: Partial<ComparedFile> = {},
): ComparedFile => ({ path, change, additions, deletions, previousPath: null, binary: false, ...more });

const COMMITTED = [
  compared('src/export/csv.ts', 'added', [21, 0]),
  compared('src/index.ts', 'renamed', [1, 1], { previousPath: 'src/main.ts' }),
];
const UNCOMMITTED = [
  compared('README.md', 'modified', [2, 1]),
  compared('package.json', 'modified', [2, 1]),
  compared('src/export/report.ts', 'modified', [4, 1]),
  compared('src/export/rows.ts', 'added', [6, 0]),
  compared('src/legacy/dump.sh', 'deleted', [0, 3]),
];

const whole = (text: string, sign: '+' | '-') => {
  const lines = text.replace(/\n$/, '').split('\n');
  const span = `1,${String(lines.length)}`;
  const at = sign === '+' ? `@@ -0,0 +${span} @@` : `@@ -${span} +0,0 @@`;
  return [at, ...lines.map((line) => `${sign}${line}`), ''].join('\n');
};
const DIFFS: Record<string, string> = {
  'src/export/report.ts': [
    '@@ -1,8 +1,11 @@',
    "-import { byDate } from './rows.ts';",
    "+import { toCsv } from './csv.ts';",
    "+import { byDate, type Row } from './rows.ts';",
    ' ',
    " export type Format = 'csv' | 'json';",
    ' ',
    ' export function report(rows: Row[], format: Format) {',
    '   const sorted = rows.toSorted(byDate);',
    "+  if (format === 'csv') return toCsv(sorted, COLUMNS);",
    '+',
    '   return JSON.stringify(sorted, null, 2);',
    ' }',
    '',
  ].join('\n'),
  'src/index.ts': [
    '@@ -1 +1 @@',
    "-export { report } from './report.ts';",
    "+export { report } from './export/report.ts';",
    '',
  ].join('\n'),
  'src/legacy/dump.sh': whole('#!/bin/sh\nset -e\nnode dump.js > report.json\n', '-'),
};

const SUBJECTS = [
  'Write rows as CSV',
  'Sort the report by date',
  'Move the entry to index.ts',
  'Say what the report is for',
  'Add fixtures for the report',
];
const AUTHORS = ['Ada Example', 'Yoke Plane'];

/** Files, history and outputs of the sessions of the demo. */
export function createDemoWorkspace(now: number) {
  const at = timestamps(now);
  const commit = (number: number): WorkspaceCommit => ({
    commit: commitId(number),
    subject: SUBJECTS[number - 11] ?? `Prepare step ${String(75 - number)}`,
    author: AUTHORS[number % 2] ?? '',
    at: at(-(number - 10) * 3 * HOUR),
  });
  /** The newest first, more than a page. */
  const commits = Array.from({ length: 64 }, (_, index) => commit(index + 11));
  const [head, second] = [commit(11), commit(12)];

  const overview: WorkspaceOverview = {
    directory: '/workspace',
    repositories: [
      {
        ...{ path: REPOSITORY, name: REPOSITORY, branch: BRANCH, commit: head.commit, base: 'main' },
        uncommitted: UNCOMMITTED.length,
        branches: [
          { ...{ ...head, name: BRANCH }, published: false, ahead: 2, behind: 0, unpushed: 2 },
          { ...{ ...commit(13), name: 'main' }, published: true, ahead: 0, behind: 0, unpushed: 0 },
        ],
        remoteBranches: ['release/2.3'],
        unpushed: [head, second],
      },
    ],
  };

  /** With a second repository, for the sessions that have a bit of everything. */
  const isFull = ({ id }: Session) => ([SESSION_IDS.paused, SESSION_IDS.streaming] as string[]).includes(id);
  const overviewOf = (session: Session): WorkspaceOverview =>
    isFull(session)
      ? {
          ...overview,
          repositories: [
            ...overview.repositories,
            ...overview.repositories.map((one) => ({ ...one, path: 'api', name: 'api', unpushed: [head] })),
          ],
        }
      : overview;

  const artifact = (number: number, title: string, path: string, change: Partial<Artifact>): Artifact => ({
    ...{ id: id(number), title, path, fileKind: 'text', mediaType: 'text/plain', bytes: 1_204 },
    ...{ sha256: String(number).repeat(64), createdAt: at(-HOUR), updatedAt: at(-number * 60_000) },
    ...change,
  });
  const contents = new Map([
    [id(1), FILES['outputs/summary.md']?.text ?? ''],
    [id(2), 'date,name,amount\n2026-01-01,first,7\n2026-01-02,second,14\n'],
    [id(3), LOGO],
    ...DEMO_PREVIEWS.map((one, index) => [id(index + 4), 'text' in one ? one.text : ''] as [string, string]),
  ]);
  const media = new Map(
    DEMO_PREVIEWS.flatMap((one, index) => ('url' in one ? [[id(index + 4), one.url] as const] : [])),
  );
  let artifacts = [
    artifact(1, 'Summary of the export', 'outputs/summary.md', {
      ...{ fileKind: 'markdown', mediaType: 'text/markdown', bytes: 96 },
    }),
    artifact(2, 'Example of a report', 'outputs/report.csv', { mediaType: 'text/csv', bytes: 61 }),
    artifact(3, 'New logo', 'outputs/logo.svg', { mediaType: 'image/svg+xml', bytes: LOGO.length }),
    ...DEMO_PREVIEWS.map(({ title, path, fileKind, mediaType, ...content }, index) =>
      artifact(index + 4, title, path, {
        ...{ fileKind, mediaType },
        bytes: 'text' in content ? new TextEncoder().encode(content.text).length : content.bytes,
        sha256: String(index + 4).padStart(64, '0'),
      }),
    ),
  ];

  function filesOf({ ownerUserId, machine }: Session): Pick<SessionOutputs['files'], 'available' | 'reason'> {
    if (ownerUserId !== USER_ID) return { available: false, reason: 'not_owner' };
    if (!machine) return { available: false, reason: 'no_machine' };
    if (machine.status === 'running') return { available: true, reason: null };
    if (machine.status === 'paused') return { available: false, reason: 'machine_paused' };
    const isComing = ['requested', 'provisioning', 'booting', 'resuming'].includes(machine.status);
    return { available: false, reason: isComing ? 'machine_starting' : 'no_machine' };
  }

  /** The other sessions have made nothing yet. */
  const produced = (session: Session) =>
    isFull(session) || ([SESSION_IDS.expiring, SESSION_IDS.archived] as string[]).includes(session.id);

  function outputs(session: Session): SessionOutputs {
    const has = produced(session);
    const kept = isFull(session) ? artifacts.slice(0, 3) : has ? artifacts : [];
    return {
      overview: has ? overviewOf(session) : null,
      overviewAt: has ? at(-60_000) : null,
      artifacts: kept,
      images: has ? [{ ...DEMO_IMAGE, messageId: id(9), sentAt: at(-HOUR) }] : [],
      usedBytes: kept.reduce((sum, { bytes }) => sum + bytes, 0),
      limits: { enabled: true, artifactBytes: 10_485_760, sessionBytes: 104_857_600 },
      files: { ...filesOf(session), viewBytes: 1_048_576, downloadBytes: 104_857_600 },
      previews: { hasAddress: false, network: 'media' },
    };
  }

  function list(path: string, ignored: boolean): DirectoryEntry[] {
    const start = path === '' ? '' : `${path}/`;
    const entries = new Map<string, DirectoryEntry>();
    for (const [file, { text, bytes, mark = null }] of Object.entries(FILES)) {
      if (!file.startsWith(start)) continue;
      const [name = '', ...below] = file.slice(start.length).split('/');
      const isFile = below.length === 0;
      const hidden = isIgnored(`${start}${name}`);
      if (hidden && !ignored) continue;
      entries.set(name, {
        ...{ name, kind: isFile ? 'file' : 'directory', modifiedAt: at(-HOUR), ignored: hidden },
        bytes: isFile ? (bytes ?? text.length) : null,
        mark: entries.get(name)?.mark ?? mark,
        repository: `${start}${name}` === REPOSITORY,
      });
    }
    if (path === 'web/src') {
      entries.set('legacy', { ...DELETED, name: 'legacy', kind: 'directory' });
    }
    if (path === 'web/src/legacy') entries.set(DELETED.name, DELETED);
    return [...entries.values()].toSorted(
      (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
    );
  }

  const encode = (text: string) =>
    btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(''));

  function diffOf(path: string): string {
    const { text = '' } = FILES[`${REPOSITORY}/${path}`] ?? {};
    return DIFFS[path] ?? whole(text, '+');
  }

  function answer(session: Session, query: WorkspaceQuery): WorkspaceAnswer | { problem: WorkspaceProblem } {
    switch (query.kind) {
      case 'overview':
        return { kind: 'overview', ...overviewOf(session) };
      case 'list': {
        const { kind, path, offset } = query;
        const entries = list(path, query.ignored);
        const end = offset + MAX_DIRECTORY_PAGE;
        const nextOffset = end < entries.length ? end : null;
        return { kind, path, entries: entries.slice(offset, end), nextOffset, total: entries.length };
      }
      case 'search': {
        const words = query.text.toLowerCase();
        const paths = Object.keys(FILES).filter(
          (path) => path.toLowerCase().includes(words) && (query.ignored || !isIgnored(path)),
        );
        return { kind: 'search', paths: paths.slice(0, 200), truncated: paths.length > 200 };
      }
      case 'file': {
        const { kind, path, offset } = query;
        const file = FILES[path];
        if (!file) {
          const isFolder = Object.keys(FILES).some((one) => one.startsWith(`${path}/`));
          return { problem: isFolder ? 'wrong_kind' : 'not_found' };
        }
        const inRepository = path.startsWith(`${REPOSITORY}/`);
        return {
          ...{ kind, path, offset, modifiedAt: at(-HOUR), fileKind: file.kind ?? 'text' },
          bytes: file.bytes ?? new TextEncoder().encode(file.text).length,
          mediaType: file.mediaType ?? 'text/plain',
          data: encode(file.text.slice(offset, offset + FILE_CHUNK_BYTES)),
          repository: inRepository ? { path: REPOSITORY, file: path.slice(REPOSITORY.length + 1) } : null,
        };
      }
      case 'log': {
        const all = query.path === null ? commits : commits.slice(0, 2);
        const end = query.offset + query.limit;
        const nextOffset = end < all.length ? end : null;
        return { kind: 'log', commits: all.slice(query.offset, end), nextOffset };
      }
      case 'commit': {
        const index = commits.findIndex((one) => one.commit === query.commit);
        const found = commits[index];
        if (!found) return { problem: 'no_commit' };
        const parent = commits[index + 1];
        const message = `${found.subject}\n\nFields with a separator, a quote or a new line are quoted.\n`;
        return {
          kind: 'commit',
          commit: { ...found, message, parents: parent ? [parent.commit] : [] },
          files: COMMITTED,
          total: COMMITTED.length,
        };
      }
      case 'compare': {
        const files = {
          base_to_files: [...UNCOMMITTED, ...COMMITTED],
          base_to_head: COMMITTED,
          head_to_files: UNCOMMITTED,
          commit: COMMITTED,
        }[query.range.kind];
        return { kind: 'compare', files, total: files.length };
      }
      case 'diff':
        return { kind: 'diff', path: query.path, binary: false, text: diffOf(query.path), truncated: false };
    }
  }

  const failure = (problem: WorkspaceProblem) =>
    Response.json(
      { error: { code: 'workspace_failed', message: 'the machine has no answer', details: { problem } } },
      { status: 422 },
    );

  function route(session: Session, method: string, [resource, itemId]: string[], body: unknown): Response {
    if (resource === 'outputs') return Response.json(outputs(session));
    if (resource === 'artifacts' && method === 'DELETE') {
      artifacts = artifacts.filter(({ id }) => id !== itemId);
      return Response.json(null);
    }
    const answered = answer(session, WorkspaceQuery.parse(body));
    return 'problem' in answered ? failure(answered.problem) : Response.json(answered);
  }

  const asAddress = (mediaType: string, text: string) => `data:${mediaType},${encodeURIComponent(text)}`;
  const urls: WorkspaceUrls = {
    file: (_org, _sessionId, { path }) => {
      const { mediaType = 'text/plain', text = LOGO } = FILES[path] ?? {};
      // Drawn, because the demo loads nothing.
      return mediaType === 'image/png' ? asAddress('image/svg+xml', LOGO) : asAddress(mediaType, text);
    },
    artifact: (_org, _sessionId, { id }) => {
      const { mediaType = 'text/plain' } = artifacts.find((one) => one.id === id) ?? {};
      return media.get(id) ?? asAddress(mediaType, contents.get(id) ?? '');
    },
    // Never asked for: the demo has no address for pages, so they stand in the frame itself.
    preview: () => 'about:blank',
  };
  return { route, urls };
}
