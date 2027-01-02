/** One variable of the file, or the trace of one that is gone. */
export interface Entry {
  name: string;
  /** Undefined: it was removed. Shells that still have it forget it. */
  value: string | undefined;
  /** The revision with which it changed. A shell that is newer leaves it alone. */
  since: number;
  /** Which of the variables belong together, and give way to something else. */
  group?: 'aws' | 'git';
}

/** Says which state of the file a shell, and everything that it started, has. */
export const REVISION_VARIABLE = 'YOKE_ENVIRONMENT_REVISION';

const GIT_VALUE = 'GIT_CONFIG_VALUE_0';
/** In the helper of git that reads the file, by which a shell knows that the configuration comes from here. */
export const GIT_MARK = '_yoke_git';

/** In single quotes, where a shell takes every character as it is. */
export const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The file with the values, which every POSIX shell can read. It sets only what changed since the shell read it
 * the last time, so that what somebody set by hand in a shell, or for one command, stays as they set it.
 */
export function environmentFile(
  revision: number,
  entries: readonly Entry[],
  notices: { since: number; lines: readonly string[] },
): string {
  const change = ({ name, value, since }: Entry): string =>
    value === undefined
      ? `if [ "$_yoke_r" -gt 0 ] && [ "$_yoke_r" -lt ${String(since)} ]; then unset ${name}; fi`
      : `if [ "$_yoke_r" -lt ${String(since)} ]; then export ${name}=${quote(value)}; fi`;
  const git = entries.filter(({ group }) => group === 'git');
  const lines = entries.flatMap((entry) => {
    if (entry.group === 'git') return [];
    // A person's own configuration stays the one that counts.
    if (entry.group !== 'aws' || entry.value === undefined) return [change(entry)];
    return [`if [ ! -e "\${HOME:-}/.aws/config" ]; then ${change(entry)}; fi`];
  });
  if (git.length > 0) {
    // A turn, or a person, can have configured git with the same variables. Then all of theirs stay.
    const ours = `case "\${${GIT_VALUE}:-}" in *${quote(GIT_MARK)}*) true ;; *) false ;; esac`;
    lines.push(`if [ -z "\${GIT_CONFIG_COUNT:-}" ] || ${ours}; then`, ...git.map(change), 'fi');
  }
  const told = notices.lines.map((line) => `printf '%s\\n' ${quote(`yoke: ${line}`)} >&2`);
  return [
    '# The values of this session, written by its runtime. They are only in memory.',
    `if [ "\${${REVISION_VARIABLE}:-0}" != ${String(revision)} ]; then`,
    `_yoke_r="\${${REVISION_VARIABLE}:-0}"`,
    `case "$_yoke_r" in *[!0-9]*) _yoke_r=0 ;; esac`,
    ...lines,
    `export ${REVISION_VARIABLE}=${String(revision)}`,
    'unset _yoke_r',
    'fi',
    ...(told.length === 0
      ? []
      : [
          'case "$-" in *i*)',
          `if [ "\${_yoke_told:-}" != ${String(notices.since)} ]; then`,
          `_yoke_told=${String(notices.since)}`,
          ...told,
          'fi ;; esac',
        ]),
    '',
  ].join('\n');
}

/**
 * What the shells of the person read at their start. It holds no value, only where they are. A shell at which
 * somebody sits reads the values again before each command, because a token can have been renewed since.
 */
export const loaderScript = (file: string): string => `# Loads the values of this session (ADR 0057).
_yoke_load() {
  if [ -r ${quote(file)} ]; then . ${quote(file)}; fi
}
_yoke_reload() {
  _yoke_status=$?
  _yoke_load
  return $_yoke_status
}
_yoke_load
case "$-" in *i*)
if [ -n "\${BASH_VERSION:-}" ]; then
  _yoke_arm() {
    _yoke_status=$?
    _yoke_armed=1
    return $_yoke_status
  }
  case "\${PROMPT_COMMAND:-}" in
    *_yoke_reload*) ;;
    *) PROMPT_COMMAND="_yoke_reload
\${PROMPT_COMMAND:-}
_yoke_arm" ;;
  esac
  # Right before a command, also when the shell waited for hours. Somebody else's trap stays.
  if [ -z "$(trap -p DEBUG)" ]; then
    trap '_yoke_last=$_; if [ -n "\${_yoke_armed:-}" ]; then _yoke_armed=; _yoke_load; fi; : "$_yoke_last"' DEBUG
  fi
elif [ -n "\${ZSH_VERSION:-}" ]; then
  eval 'typeset -ga precmd_functions preexec_functions
    precmd_functions=(\${precmd_functions:#_yoke_reload} _yoke_reload)
    preexec_functions=(\${preexec_functions:#_yoke_reload} _yoke_reload)'
fi
;; esac
`;

const BEGIN = '# >>> values of the Yoke session >>>';
const END = '# <<< values of the Yoke session <<<';

/** The content of a start-up file of a shell, with the lines that load the values at its top. */
export function withHook(content: string, loader: string): string {
  const block = `${BEGIN}\nif [ -r ${quote(loader)} ]; then . ${quote(loader)}; fi\n${END}\n`;
  const start = content.indexOf(BEGIN);
  const end = content.indexOf(END);
  // First, because many of these files end early for a shell at which nobody sits.
  if (start === -1 || end < start) return block + content;
  return content.slice(0, start) + block + content.slice(end + END.length).replace(/^\n/, '');
}
