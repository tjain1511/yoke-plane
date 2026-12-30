// Stands in for `agy login --no-browser`, 1.6.6: the same words, in the same order, on the same streams,
// and the same files. Usage: node fake-agy-login.mjs <url of GoogleStub> login --no-browser
// Also for `agy usage --json`, with the login that is in HOME.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { URL, URLSearchParams } from 'node:url';

const [google, command, flag] = process.argv.slice(2);
if (`${command} ${flag}` !== 'login --no-browser' && `${command} ${flag}` !== 'usage --json')
  throw new Error(`unexpected arguments: ${command} ${flag}`);

const fail = (words) => {
  process.stderr.write(`Error: ${words}\n`);
  process.exit(1);
};
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const readLine = async () => (await lines.next()).value;
const ask = async (path, body) => {
  const response = await fetch(`${google}${path}`, { method: 'POST', body: new URLSearchParams(body) });
  return { ok: response.ok, body: await response.json() };
};

const directory = join(process.env.HOME, '.gemini/antigravity-cli');
const file = join(directory, 'antigravity-oauth-token-unified');

if (command === 'usage') {
  // The same words without the empty file beside the login, for a login that is refused, for none, and without a network.
  const signIn = () =>
    fail('Please sign in to view account usage. Launch the CLI without arguments to sign in.');
  let access_token;
  try {
    // It has to be there.
    readFileSync(`${file}-session`);
    access_token = JSON.parse(readFileSync(file, 'utf8')).token.access_token;
  } catch {
    signIn();
  }
  const answer = await ask('/usage', { access_token }).catch(signIn);
  if (!answer.ok) signIn();
  const weekly = { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly' };
  const bucket = { ...weekly, remaining_fraction: answer.body.left, reset_time: '2027-01-04T12:53:04Z' };
  const data = { groups: [{ name: 'Gemini Models', buckets: [bucket] }] };
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data } }));
  process.exit(0);
}

const verifier = randomBytes(32).toString('base64url');
const redirectUri = 'https://antigravity.google/oauth-callback';
const url = new URL('https://accounts.google.com/o/oauth2/auth');
url.search = new URLSearchParams({
  client_id: 'synthetic-client',
  code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  code_challenge_method: 'S256',
  redirect_uri: redirectUri,
  response_type: 'code',
  state: randomBytes(12).toString('base64url'),
}).toString();
process.stdout.write(`Open this URL in a browser to sign in with Google:\n\n  ${url.href}\n\n`);
process.stdout.write('Paste the authorization code (or full callback URL) and press Enter:\n');

const pasted = await readLine();
if (!pasted) fail('login cancelled: no authorization code was entered');
const code = pasted.startsWith('https://') ? (new URL(pasted).searchParams.get('code') ?? '') : pasted;
const exchanged = await ask('/token', {
  grant_type: 'authorization_code',
  code,
  code_verifier: verifier,
}).catch(() =>
  fail('token exchange failed: Post "https://oauth2.googleapis.com/token": dial tcp: connection refused'),
);
if (!exchanged.ok) {
  process.stderr.write(
    'E1230 05:08:52.356710       1 unified_oauth.go:278] unifiedOAuth: token exchange failed\n',
  );
  fail(`token exchange failed: oauth2: "${exchanged.body.error}" "Malformed auth code."`);
}
const token = exchanged.body;
const account = await ask('/account', { access_token: token.access_token });
if (!account.ok) fail(account.body.error);
const { email, plans } = account.body;

const listed = plans.map((plan, index) => `  ${index + 1}. ${plan}\n`).join('');
process.stdout.write(`\nSelect a plan for ${email}:\n${listed}`);
process.stdout.write(`Enter plan number (1-${plans.length}, or q to cancel): `);
const plan = plans[Number(await readLine()) - 1];
if (!plan) fail('login cancelled: no input was entered');

mkdirSync(directory, { recursive: true });
const content = {
  token: { ...token, expiry: new Date(Date.now() + 3_600_000).toISOString() },
  auth_method: 'consumer',
  unified: true,
  id_token_email: email,
  tier_display_name: plan,
};
writeFileSync(file, JSON.stringify(content), { mode: 0o600 });
writeFileSync(`${file}-session`, '', { mode: 0o600 });
process.stdout.write(`Signed in as ${email} (${plan}).\n`);
process.exit(0);
