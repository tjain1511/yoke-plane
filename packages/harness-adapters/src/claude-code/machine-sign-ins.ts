import { MachineSignIn } from '@yoke/contracts';
import { z } from 'zod';
import type { FoundSignIn, MachineSignInReader } from '../server-sign-ins.ts';
import { keyOf, parseEntry } from './server-entry.ts';

/** Where the program has its configuration: from the directory of the session, and from HOME. */
export interface SignInHomes {
  harness: string;
  terminal?: string;
}

/**
 * Runs on a machine, in the directory of the session or below it. The turns have their configuration in a
 * directory of the session; a plain terminal had one of its own in its HOME. Prints names and addresses, or
 * the one entry that was asked for, and nothing of the login of Claude Code.
 */
const scriptFor = ({ harness, terminal }: SignInHomes) => `
const fs = require('node:fs'), path = require('node:path');
const wanted = process.argv[1] ? JSON.parse(Buffer.from(process.argv[1], 'base64url').toString()) : null;
const homes = [];
for (let at = process.cwd(); ; at = path.dirname(at)) {
  homes.push(['harness', path.join(at, '${harness}')]);
  if (path.dirname(at) === at) break;
}
${terminal === undefined ? '' : `if (process.env.HOME) homes.push(['terminal', path.join(process.env.HOME, '${terminal}')]);`}
const found = [], seen = new Set();
for (const [place, home] of homes) {
  let entries;
  try {
    const file = fs.realpathSync(path.join(home, '.credentials.json'));
    if (seen.has(file) || fs.statSync(file).size > 1048576) continue;
    seen.add(file);
    entries = JSON.parse(fs.readFileSync(file, 'utf8')).mcpOAuth;
  } catch { continue; }
  for (const [key, entry] of Object.entries(entries || {})) {
    if (!entry || !entry.accessToken) continue;
    const problem = entry.refreshToken ? null : 'not_renewable';
    const one = { key, name: entry.serverName, url: entry.serverUrl, place, problem };
    if (!wanted) found.push(one);
    else if (key === wanted.key && place === wanted.place) found.push({ key, entry });
  }
}
console.log('<yoke-sign-ins>' + JSON.stringify(found.slice(0, 100)) + '</yoke-sign-ins>');
`;

/** With the Node.js that the runtime came with, where the machine has none of its own. */
const run = (homes: SignInHomes, argument = ''): string => {
  const script = Buffer.from(scriptFor(homes)).toString('base64');
  const load = `eval(Buffer.from("${script}","base64").toString())`;
  return `PATH="$PATH:$(echo /opt/yoke/node-*/bin | tr ' ' ':')" node -e '${load}' ${argument}`.trim();
};

/** A shell may say something before and after it. */
function read(output: string): unknown {
  const [, text] = /<yoke-sign-ins>([\s\S]*?)<\/yoke-sign-ins>/.exec(output) ?? [];
  try {
    return text === undefined ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

const Found = z.array(z.unknown());
const Listed = MachineSignIn.extend({ key: z.string().max(200) });
const Taken = z.tuple([z.object({ key: z.string(), entry: z.unknown() })]);

/** The key covers all that is sent to the server, so it is another one where that is more than an address. */
const looked = (one: FoundSignIn): FoundSignIn =>
  one.key === keyOf(one) ? one : { ...one, problem: 'needs_more' };

export const machineSignIns = (homes: SignInHomes): MachineSignInReader => ({
  list: run(homes),
  parseList: (output) => {
    const listed = (Found.safeParse(read(output)).data ?? []).flatMap(
      (one) => Listed.safeParse(one).data ?? [],
    );
    return listed.filter(({ url }) => /^https?:/.test(url)).map(looked);
  },
  take: ({ key, place }) => run(homes, Buffer.from(JSON.stringify({ key, place })).toString('base64url')),
  parseTaken: (output, { key, name: from, url }, name) => {
    const taken = Taken.safeParse(read(output)).data?.[0];
    const entry = parseEntry(taken?.entry);
    if (taken?.key !== key || entry?.serverName !== from || entry.serverUrl !== url) return undefined;
    if (!entry.accessToken || !entry.refreshToken) return undefined;
    return JSON.stringify({ key: keyOf({ name, url }), entry: { ...entry, serverName: name } });
  },
});
