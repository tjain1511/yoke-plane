import { SkillContent } from '@yoke/contracts';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { sentence } from '../../lib/format.ts';
import type { ContentProblems } from './skill-editor.tsx';

const FIELDS = Object.keys(SkillContent.shape) as (keyof SkillContent)[];
const TEXTS: Partial<Record<string, string>> = {
  'description:too_small': 'Say what it does.',
  'instructions:too_small': 'Write what the agent should do.',
};

/** What is wrong with the content, before anything is sent. */
export function checkContent(
  value: SkillContent,
): { ok: true; content: SkillContent } | { ok: false; problems: ContentProblems } {
  const parsed = SkillContent.safeParse(value);
  if (parsed.success) return { ok: true, content: parsed.data };
  const problems: ContentProblems = {};
  for (const { path, code, message } of parsed.error.issues) {
    const field = FIELDS.find((name) => name === path[0]);
    if (!field || problems[field] !== undefined) continue;
    const file = field === 'files' && typeof path[1] === 'number' ? value.files[path[1]]?.path : undefined;
    problems[field] =
      TEXTS[`${field}:${code}`] ?? (file === undefined ? sentence(message) : `${file}: ${message}`);
  }
  return { ok: false, problems };
}

/** The same from an answer of the API. Null when it is about something else. */
export function problemsOf(error: unknown): ContentProblems | null {
  const problems: ContentProblems = {};
  for (const { path, message } of invalidFields(error)) {
    const field = FIELDS.find((name) => path.split('.').includes(name));
    if (field) problems[field] ??= sentence(message);
  }
  return Object.keys(problems).length > 0 ? problems : null;
}

export const reasonOf = (error: unknown): string => {
  const [first] = invalidFields(error);
  return sentence(first?.message ?? errorMessage(error));
};
