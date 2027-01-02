/** The front matter and the text of a `SKILL.md` that somebody else wrote. */
export interface SkillMarkdown {
  name: string | null;
  description: string;
  whenToUse: string;
  instructions: string;
  /** Fields of the front matter that the platform does not take over. */
  ignored: string[];
}

/** Said about the skill, and without any effect. Not worth a remark when it is left out. */
const INFORMATIVE = new Set(['license', 'version', 'author', 'metadata', 'compatibility', 'tags', 'title']);

/**
 * Reads the part of YAML that front matter is written in: `key: value` with plain, quoted and block text.
 * What is nested under a key counts as a value nobody asked for. Never fails: a file without front matter
 * is all instructions.
 */
export function parseSkillMarkdown(source: string): SkillMarkdown {
  const { fields, body } = parseFrontMatter(source);
  const take = (...keys: string[]): string => {
    let value = '';
    for (const key of keys) {
      value ||= oneLine(fields.get(key) ?? '');
      fields.delete(key);
    }
    return value;
  };
  return {
    name: take('name') || null,
    description: take('description'),
    whenToUse: take('when_to_use', 'when-to-use', 'whenToUse'),
    instructions: body,
    ignored: [...fields.keys()].filter((key) => !INFORMATIVE.has(key)),
  };
}

/** The fields of the front matter, each as text, and what comes after it. */
export function parseFrontMatter(source: string): { fields: Map<string, string>; body: string } {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?\n)?---[ \t]*(?:\n|$)/.exec(text);
  return {
    fields: parseFields(match?.[1] ?? ''),
    body: (match ? text.slice(match[0].length) : text).trim(),
  };
}

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function parseFields(source: string): Map<string, string> {
  const fields = new Map<string, string>();
  const lines = source.split('\n');
  for (let at = 0; at < lines.length;) {
    const match = /^([A-Za-z][\w-]*)[ \t]*:(?:[ \t]+([^\n]*))?$/.exec(lines[at++] ?? '');
    if (!match) continue;
    const more: string[] = [];
    // Everything indented, the items of a list, and empty lines in between belong to the key.
    while (at < lines.length && /^(?:[ \t]|-[ \t]|$)/.test(lines[at] ?? ''))
      more.push((lines[at++] ?? '').trim());
    const [, key = '', first = ''] = match;
    const block = /^[|>][-+0-9]*[ \t]*(?:#.*)?$/.test(first);
    fields.set(key, block ? more.join('\n') : scalar([first, ...more].join('\n').trim()));
  }
  return fields;
}

/** What stands for white space ends up as a space anyway. */
const ESCAPES: Readonly<Record<string, string>> = { n: ' ', t: ' ', r: ' ', f: ' ', b: '\b' };

function scalar(text: string): string {
  const double = /^"((?:[^"\\]|\\[\s\S])*)"/.exec(text);
  if (double) {
    return (double[1] ?? '').replace(
      /\\(?:u([0-9a-fA-F]{4})|([\s\S]))/g,
      (_all, code?: string, char?: string) =>
        code ? String.fromCharCode(parseInt(code, 16)) : (ESCAPES[char ?? ''] ?? char ?? ''),
    );
  }
  const single = /^'((?:[^']|'')*)'/.exec(text);
  if (single) return (single[1] ?? '').replaceAll("''", "'");
  return text.replace(/(?:^|[ \t])#.*$/gm, '');
}
