/**
 * Whether a shell command only reads, for the plan mode. It says no to everything it does not know:
 * the agent then has to look some other way, while a wrong yes would change something.
 */

/** Commands without an option that writes or runs something. */
const HARMLESS = new Set([
  ...['cat', 'head', 'tail', 'wc', 'nl', 'cut', 'tr', 'grep', 'egrep', 'fgrep', 'ls', 'tree', 'stat', 'file'],
  ...['du', 'df', 'pwd', 'cd', 'echo', 'printf', 'true', 'basename', 'dirname', 'realpath', 'readlink'],
  ...['which', 'uname', 'whoami', 'id', 'diff', 'cmp', 'sha256sum', 'md5sum', 'jq'],
]);
const GIT = new Set(['status', 'ls-files', 'log', 'show', 'diff', 'blame', 'rev-parse', 'shortlog']);
/** Options of the others that write a file or run a program. */
const DANGEROUS: Record<string, RegExp> = {
  find: /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/,
  rg: /^(--pre|--pre-glob|--hostname-bin|--search-zip|-[a-zA-Z]*z)/,
  git: /^(--output|--ext-diff|--textconv|-O|--open-files-in-pager)/,
  tree: /^-[a-zA-Z]*[oR]/,
  file: /^(-[a-zA-Z]*C|--compile)/,
};

type Token = { text: string; quoted: boolean } | { operator: true };
/** Anything that makes a shell do more than run a command with its arguments. */
const SPECIAL = /[$`\\()<>&;|#{}!\n\r]/;

/** The words of a command line and what joins its commands. Undefined when it holds anything else. */
function tokens(line: string): Token[] | undefined {
  const found: Token[] = [];
  let rest = line.trim();
  while (rest !== '') {
    const operator = /^(\|\||&&|;|\|)(?!&)\s*/.exec(rest);
    if (operator) {
      found.push({ operator: true });
      rest = rest.slice(operator[0].length);
      continue;
    }
    const silence = /^2>(\/dev\/null|&1)(?=\s|$|[;|])\s*/.exec(rest);
    if (silence) {
      rest = rest.slice(silence[0].length);
      continue;
    }
    let text = '';
    let quoted = false;
    for (let part; (part = /^(?:'([^']*)'|"([^"$`\\!]*)"|([^\s'"|;&]+))/.exec(rest));) {
      const [whole, single, double, plain] = part;
      if (plain !== undefined && SPECIAL.test(plain)) return undefined;
      if (plain === undefined) quoted = true;
      text += single ?? double ?? plain ?? '';
      rest = rest.slice(whole.length);
    }
    if (text === '' && !quoted) return undefined;
    if (rest !== '' && !/^[\s|;&]/.test(rest)) return undefined;
    if (/^[^\S\n\r]*[\n\r]/.test(rest)) return undefined;
    rest = rest.trimStart();
    found.push({ text, quoted });
  }
  return found;
}

function harmless(words: readonly { text: string; quoted: boolean }[]): boolean {
  const [command, ...args] = words;
  if (!command || command.quoted) return false;
  const name = command.text;
  const dangerous = DANGEROUS[name];
  if (dangerous) {
    // A file with the name of an option could come out of a pattern.
    if (args.some(({ text, quoted }) => dangerous.test(text) || (!quoted && /[*?[]/.test(text))))
      return false;
  }
  if (name === 'git') return args[0] !== undefined && GIT.has(args[0].text);
  return HARMLESS.has(name) || name === 'find' || name === 'rg';
}

export function onlyReads(line: string): boolean {
  const all = tokens(line);
  if (!all || all.length === 0) return false;
  const commands: { text: string; quoted: boolean }[][] = [[]];
  for (const token of all) {
    if ('operator' in token) commands.push([]);
    else commands.at(-1)?.push(token);
  }
  return commands.every(harmless);
}

/**
 * The files that a command line shows, when it does nothing else. Undefined for everything that this does
 * not know for sure.
 */
export function filesShown(line: string): string[] | undefined {
  const all = tokens(line);
  if (!all || all.length === 0) return undefined;
  const commands: string[][] = [[]];
  for (const token of all) {
    if ('operator' in token) commands.push([]);
    // A pattern stands for names that nobody sees here.
    else if (!token.quoted && /[*?[~]/.test(token.text)) return undefined;
    else commands.at(-1)?.push(token.text);
  }
  const files: string[] = [];
  for (const [name, ...args] of commands) {
    // Only some lines of a file.
    const rest =
      name === 'sed' && args[0] === '-n' && /^\d+(,\d+)?p$/.test(args[1] ?? '') ? args.slice(2) : args;
    if (!['cat', 'ls'].includes(name ?? '') && rest === args) return undefined;
    const named = rest.filter((arg) => name === 'sed' || !/^-[a-zA-Z0-9]+$/.test(arg));
    if (named.length === 0) return undefined;
    files.push(...named);
  }
  return files;
}

/** The command in `/bin/bash -lc '…'`, as Codex reports what it runs. */
export function unwrapShell(line: string): string | undefined {
  const [, quoted] = /^(?:\S*\/)?(?:ba|z|da)?sh -l?c (.+)$/s.exec(line) ?? [];
  if (quoted === undefined) return line;
  const [, single, double, bare] = /^(?:'([^']*)'|"([^"$`\\!]*)"|([\w./-]+))$/s.exec(quoted) ?? [];
  return single ?? double ?? bare;
}

/** One word for a shell in which nothing is replaced: parts in quotes and parts without. */
const WORD = /'([^']*)'|"((?:[^"\\$`]|\\[\s\S])*)"|\\([^\n])|([\w./:=@%+,-]+)/y;

/** Like `unwrapShell`, but only for people to read: it also takes quotes in quotes, and gives up on nothing. */
export function shownCommand(line: string): string {
  const [, word] = /^(?:\S*\/)?(?:ba|z|da)?sh -l?c ([\s\S]+)$/.exec(line) ?? [];
  if (word === undefined) return line;
  let command = '';
  WORD.lastIndex = 0;
  while (WORD.lastIndex < word.length) {
    const [found, single, double, escaped, bare] = WORD.exec(word) ?? [];
    // More than one word, or something that the shell would replace.
    if (found === undefined) return line;
    command +=
      single ??
      double?.replace(/\\([$`"\\\n])/g, (_, one: string) => (one === '\n' ? '' : one)) ??
      escaped ??
      bare ??
      '';
  }
  return command === '' ? line : command;
}
