/** Names of highlight.js, by the end of a file name. What is missing here is shown in one colour. */
const BY_ENDING: Record<string, string> = {
  ...{ ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript' },
  ...{ js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript' },
  ...{ json: 'json', jsonc: 'json', webmanifest: 'json', map: 'json' },
  ...{ css: 'css', scss: 'scss', less: 'less' },
  ...{ html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', plist: 'xml' },
  ...{ md: 'markdown', mdx: 'markdown', markdown: 'markdown' },
  ...{ py: 'python', pyi: 'python', rb: 'ruby', php: 'php', pl: 'perl', lua: 'lua', r: 'r' },
  ...{ go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', cs: 'csharp' },
  ...{ c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', m: 'objectivec' },
  ...{ sh: 'bash', bash: 'bash', zsh: 'bash', env: 'bash' },
  ...{ yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini' },
  ...{ sql: 'sql', graphql: 'graphql', gql: 'graphql', diff: 'diff', patch: 'diff' },
};
const BY_NAME: Record<string, string> = {
  makefile: 'makefile',
  containerfile: 'bash',
  dockerfile: 'bash',
  gemfile: 'ruby',
  rakefile: 'ruby',
};

export function languageOf(path: string): string | null {
  const name = (path.split('/').at(-1) ?? '').toLowerCase();
  const ending = name.includes('.') ? (name.split('.').at(-1) ?? '') : '';
  return BY_NAME[name] ?? BY_NAME[name.split('.')[0] ?? ''] ?? BY_ENDING[ending] ?? null;
}
