import { FakeAgent, FakeCommand } from './activities.ts';
import { z } from 'zod';

/** One step of a fake turn, parsed from the message text. See the package README. */
export type Step =
  | { kind: 'echo'; text: string }
  | { kind: 'tool'; server: string; tool: string; args: unknown }
  | { kind: 'slow'; seconds: number }
  | { kind: 'fail'; message: string }
  | { kind: 'remember'; key: string; value: string }
  | { kind: 'recall'; key: string }
  | { kind: 'restored' }
  | { kind: 'note' }
  | { kind: 'model' }
  | { kind: 'mode' }
  /** `soFar`: also says it at once, as the CLIs do that count while they work. */
  | { kind: 'usage'; input: number; output: number; soFar: boolean }
  | { kind: 'limits'; used: number[] }
  | { kind: 'limit' }
  /** The context is full, and the harness compacts by itself. */
  | { kind: 'autocompact' }
  | { kind: 'env'; name: string }
  | { kind: 'fingerprint'; name: string }
  | { kind: 'refresh'; name: string }
  | { kind: 'read'; path: string }
  | { kind: 'write'; path: string; text: string }
  | { kind: 'git'; args: string[] }
  | { kind: 'images' }
  | { kind: 'show'; colour: string }
  /** What the instructions of a skill say, or the names of all. */
  | { kind: 'skill'; name: string }
  | { kind: 'skills' }
  /** What the plugins said before the message. */
  | { kind: 'context' }
  | { kind: 'agent'; agent: FakeAgent }
  | { kind: 'background'; command: FakeCommand }
  | { kind: 'ask'; ask: FakeQuestion }
  | { kind: 'invalid'; line: string };

/** `/ask`: a question to the person. */
export const FakeQuestion = z.strictObject({
  question: z.string().min(1),
  header: z.string().nullable().default(null),
  options: z.array(z.string()).default([]),
  multiple: z.boolean().default(false),
  /** Goes on without the answer, which is the next message. */
  later: z.boolean().default(false),
});
export type FakeQuestion = z.infer<typeof FakeQuestion>;

const KEY = '[A-Za-z0-9_.-]+';

const json = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const usage = (rest: string, soFar: boolean): Step | undefined => {
  const [, input, output] = /^(\d{1,12})\s+(\d{1,12})$/.exec(rest) ?? [];
  return input && output ? { kind: 'usage', input: Number(input), output: Number(output), soFar } : undefined;
};

const DIRECTIVES: Record<string, (rest: string) => Step | undefined> = {
  tool: (rest) => {
    const [, server, tool, json] = /^(\S+)\s+(\S+)(?:\s+(.+))?$/.exec(rest) ?? [];
    if (!server || !tool) return undefined;
    try {
      return { kind: 'tool', server, tool, args: JSON.parse(json ?? '{}') as unknown };
    } catch {
      return undefined;
    }
  },
  shell: (rest) =>
    rest === '' ? undefined : { kind: 'tool', server: 'fake', tool: 'shell', args: { command: rest } },
  slow: (rest) => (/^\d+(\.\d+)?$/.test(rest) ? { kind: 'slow', seconds: Number(rest) } : undefined),
  fail: (rest) => ({ kind: 'fail', message: rest || 'failed on request' }),
  remember: (rest) => {
    const [, key, value] = new RegExp(`^(${KEY})=(.+)$`).exec(rest) ?? [];
    return key && value ? { kind: 'remember', key, value } : undefined;
  },
  recall: (rest) => (new RegExp(`^${KEY}$`).test(rest) ? { kind: 'recall', key: rest } : undefined),
  note: (rest) => (rest === '' ? { kind: 'note' } : undefined),
  restored: (rest) => (rest === '' ? { kind: 'restored' } : undefined),
  mode: (rest) => (rest === '' ? { kind: 'mode' } : undefined),
  model: (rest) => (rest === '' ? { kind: 'model' } : undefined),
  usage: (rest) => usage(rest, false),
  using: (rest) => usage(rest, true),
  limits: (rest) => {
    const used = rest.split(/\s+/);
    return used.length <= 2 && used.every((percent) => /^\d{1,3}$/.test(percent))
      ? { kind: 'limits', used: used.map(Number) }
      : undefined;
  },
  limit: (rest) => (rest === '' ? { kind: 'limit' } : undefined),
  autocompact: (rest) => (rest === '' ? { kind: 'autocompact' } : undefined),
  env: (rest) => (/^\w+$/.test(rest) ? { kind: 'env', name: rest } : undefined),
  show: (rest) => (/^#[0-9a-f]{6}$/.test(rest) ? { kind: 'show', colour: rest } : undefined),
  images: (rest) => (rest === '' ? { kind: 'images' } : undefined),
  skill: (rest) => (/^[\w.:-]+$/.test(rest) ? { kind: 'skill', name: rest } : undefined),
  context: (rest) => (rest === '' ? { kind: 'context' } : undefined),
  skills: (rest) => (rest === '' ? { kind: 'skills' } : undefined),
  read: (rest) => (rest === '' ? undefined : { kind: 'read', path: rest }),
  write: (rest) => {
    const [, path, text] = /^(\S+)\s+(.+)$/.exec(rest) ?? [];
    return path && text ? { kind: 'write', path, text } : undefined;
  },
  git: (rest) => {
    const args = [...rest.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, plain]) => quoted ?? plain ?? '');
    return args.length > 0 ? { kind: 'git', args } : undefined;
  },
  agent: (rest) => {
    const agent = FakeAgent.safeParse(json(rest));
    return agent.success ? { kind: 'agent', agent: agent.data } : undefined;
  },
  background: (rest) => {
    const command = FakeCommand.safeParse(json(rest));
    return command.success ? { kind: 'background', command: command.data } : undefined;
  },
  ask: (rest) => {
    const ask = FakeQuestion.safeParse(json(rest));
    return ask.success ? { kind: 'ask', ask: ask.data } : undefined;
  },
  fingerprint: (rest) => (/^\w+$/.test(rest) ? { kind: 'fingerprint', name: rest } : undefined),
  refresh: (rest) => (/^\w+$/.test(rest) ? { kind: 'refresh', name: rest } : undefined),
};

/** One directive per line; consecutive other lines form one echo. */
export function parseScript(input: string): Step[] {
  const steps: Step[] = [];
  let plain: string[] = [];
  const flush = () => {
    const text = plain.join('\n').trim();
    if (text) steps.push({ kind: 'echo', text });
    plain = [];
  };
  for (const line of input.split(/\r?\n/)) {
    const [, name = '', rest = ''] = /^\s*\/([a-z]+)(?:\s+(.*))?$/.exec(line) ?? [];
    const parse = Object.hasOwn(DIRECTIVES, name) ? DIRECTIVES[name] : undefined;
    if (!parse) {
      plain.push(line);
      continue;
    }
    flush();
    steps.push(parse(rest.trim()) ?? { kind: 'invalid', line: line.trim() });
  }
  flush();
  return steps.length > 0 ? steps : [{ kind: 'echo', text: '' }];
}

/**
 * `key=value` facts in restored conversation text. After `/remember` the value runs to the end of
 * the line; elsewhere it ends at whitespace. Later facts replace earlier ones.
 */
export function factsFrom(text: string): Record<string, string> {
  const facts = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const [, key, value] = new RegExp(`/remember\\s+(${KEY})=(.+)$`).exec(line) ?? [];
    if (key && value) {
      facts.set(key, value.trim());
      continue;
    }
    for (const [, k, v] of line.matchAll(new RegExp(`(${KEY})=(\\S+)`, 'g'))) {
      if (k && v) facts.set(k, v.replace(/[.,;]+$/, ''));
    }
  }
  return Object.fromEntries(facts);
}
