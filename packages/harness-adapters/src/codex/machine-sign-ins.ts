import { CallbackPort, MachineSignIn } from '@yoke/contracts';
import { z } from 'zod';
import type { FoundSignIn, MachineSignInReader } from '../server-sign-ins.ts';
import { keyOf, parseEntry } from './server-entry.ts';

/**
 * Runs on a machine, in the directory of the session or below it. Terminals have the folder of Codex in a
 * directory of the session; before that they had the one in their HOME. Prints names and addresses, or the one
 * entry that was asked for. The login of Codex is in another file. The secret of a client
 * of one's own is in the configuration: of that only the table of this one server is looked at.
 */
const SCRIPT = `
const fs = require('node:fs'), path = require('node:path');
const wanted = process.argv[1] ? JSON.parse(Buffer.from(process.argv[1], 'base64url').toString()) : null;
const homes = [];
for (let at = process.cwd(); ; at = path.dirname(at)) {
  homes.push(['harness', path.join(at, '.yoke/harness/codex/.codex-terminal')]);
  if (path.dirname(at) === at) break;
}
if (process.env.HOME) homes.push(['terminal', path.join(process.env.HOME, '.codex')]);
const clientIn = (home, name) => {
  let text = '';
  try { text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8'); } catch {}
  const at = [name, JSON.stringify(name)].map((one) => '[mcp_servers.' + one + '.oauth]');
  const lines = text.split('\\n').map((line) => line.trim());
  const start = lines.findIndex((line) => at.includes(line));
  if (start < 0) return {};
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('['));
  const own = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\\n');
  const secret = /^client_secret *= *"([^"]+)"/m.exec(own);
  const port = /^callback_port *= *([0-9]+)/m.exec(own);
  return { client: { clientSecret: secret && secret[1], callbackPort: port && Number(port[1]) } };
};
const found = [], seen = new Set();
for (const [place, home] of homes) {
  let entries;
  try {
    const file = fs.realpathSync(path.join(home, '.credentials.json'));
    if (seen.has(file) || fs.statSync(file).size > 1048576) continue;
    seen.add(file);
    entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { continue; }
  for (const [key, entry] of Object.entries(entries || {})) {
    if (!entry || !entry.access_token) continue;
    const problem = entry.refresh_token ? null : 'not_renewable';
    const one = { key, name: entry.server_name, url: entry.server_url, place, problem };
    if (!wanted) found.push(one);
    else if (key === wanted.key && place === wanted.place) found.push({ key, entry, ...clientIn(home, entry.server_name) });
  }
}
console.log('<yoke-sign-ins>' + JSON.stringify(found.slice(0, 100)) + '</yoke-sign-ins>');
`;

/** With the Node.js that the runtime came with, where the machine has none of its own. */
const run = (argument = ''): string => {
  const load = `eval(Buffer.from("${Buffer.from(SCRIPT).toString('base64')}","base64").toString())`;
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
const Taken = z.tuple([
  z.object({
    key: z.string(),
    entry: z.unknown(),
    client: z
      .object({ clientSecret: z.string().max(4_000).nullable(), callbackPort: CallbackPort.nullable() })
      .optional(),
  }),
]);

/** The key covers all that is sent to the server, so it is another one where that is more than an address. */
const looked = (one: FoundSignIn): FoundSignIn =>
  one.key === keyOf(one) ? one : { ...one, problem: 'needs_more' };

export const machineSignIns: MachineSignInReader = {
  list: run(),
  parseList: (output) => {
    const listed = (Found.safeParse(read(output)).data ?? []).flatMap(
      (one) => Listed.safeParse(one).data ?? [],
    );
    return listed.filter(({ url }) => /^https?:/.test(url)).map(looked);
  },
  take: ({ key, place }) => run(Buffer.from(JSON.stringify({ key, place })).toString('base64url')),
  parseTaken: (output, { key, name: from, url }, name) => {
    const taken = Taken.safeParse(read(output)).data?.[0];
    const entry = parseEntry(taken?.entry);
    if (taken?.key !== key || entry?.server_name !== from || entry.server_url !== url) return undefined;
    if (!entry.access_token || !entry.refresh_token) return undefined;
    const { client } = taken;
    const kept = { key: keyOf({ name, url }), entry: { ...entry, server_name: name } };
    return JSON.stringify({ ...kept, ...(client && { client }) });
  },
};
