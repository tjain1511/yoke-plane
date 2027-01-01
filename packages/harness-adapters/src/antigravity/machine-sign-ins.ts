import { MachineSignIn } from '@yoke/contracts';
import { z } from 'zod';
import { nodeCommand, PRINT, printed } from '../cli/on-machine.ts';
import type { MachineSignInReader } from '../server-sign-ins.ts';
import { CONFIG_FILE } from './connectors.ts';
import { parseEntry, SIGN_INS_FILE } from './server-entry.ts';

/**
 * Runs on a machine. The CLI keeps sign-ins by the address of a server, and the names in its configuration.
 * Prints names and addresses, or the one entry that was asked for. A client of one's own is in the entry too.
 */
const SCRIPT = `
const fs = require('node:fs'), path = require('node:path');
const wanted = process.argv[1] ? JSON.parse(Buffer.from(process.argv[1], 'base64url').toString()) : null;
const read = (name) => {
  try {
    const file = path.join(process.env.HOME, name);
    return fs.statSync(file).size > 1048576 ? {} : JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch { return {}; }
};
const signIns = read('${SIGN_INS_FILE}');
const found = [];
for (const [name, server] of Object.entries(read('${CONFIG_FILE}').mcpServers || {})) {
  const url = server && (server.serverUrl || server.url);
  const entry = typeof url === 'string' && Object.hasOwn(signIns, url) ? signIns[url] : undefined;
  if (!entry || !entry.token || !entry.token.access_token) continue;
  const needsMore = Object.keys(server.headers || {}).length > 0 || server.authProviderType;
  const problem = needsMore ? 'needs_more' : entry.token.refresh_token ? null : 'not_renewable';
  if (!wanted) found.push({ key: name, name, url, place: 'terminal', problem });
  else if (name === wanted.key) found.push({ key: name, url, entry });
}
(${PRINT})(found.slice(0, 100));
`;

const Found = z.array(z.unknown());
const Listed = MachineSignIn.extend({ key: z.string().max(200) });
const Taken = z.tuple([z.object({ key: z.string(), url: z.string(), entry: z.unknown() })]);

/** The turns use what is in HOME too, so there is one place. */
export const machineSignIns: MachineSignInReader = {
  list: nodeCommand(SCRIPT),
  parseList: (output) =>
    (Found.safeParse(printed(output)).data ?? [])
      .flatMap((one) => Listed.safeParse(one).data ?? [])
      .filter(({ url }) => /^https?:/.test(url)),
  take: ({ key }) => nodeCommand(SCRIPT, Buffer.from(JSON.stringify({ key })).toString('base64url')),
  parseTaken: (output, { key, url }) => {
    const taken = Taken.safeParse(printed(output)).data?.[0];
    const entry = parseEntry(taken?.entry);
    if (taken?.key !== key || taken.url !== url || !entry?.token.refresh_token) return undefined;
    return JSON.stringify({ url, entry });
  },
};
