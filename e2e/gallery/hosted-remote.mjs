// Steps of `HOSTED_CHECK=experience` for the ways to the machine of a session: `terminal-tabs`,
// `ports-auto`, `ports-private` (after `ports-auto`) and `ssh-endpoint`. Started by hosted-work.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { URL } from 'node:url';
import ssh2 from 'ssh2';
import { button, done, log, look, WEB_URL } from './real-browser.mjs';

const START = 90_000;
const PORT = 4173;

export function remote({ page, api, check, picture, undo }, { openTerminal, session }) {
  const access = () => `/sessions/${session()}/access`;
  let address;

  async function terminalTabs() {
    await check('several terminals go on side by side, also when the page is loaded again', async () => {
      const { terminal, printed, enter } = await openTerminal();
      await enter('first=$((40 + 2)); pwd');
      await button(terminal, 'New terminal').click();
      const tab = (number) => terminal.getByRole('tab', { name: `Terminal ${number}` });
      await tab(2).waitFor();
      await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
      await enter('second=$((50 + 7)); echo "two-$second"');
      await printed.getByText('two-57').first().waitFor();
      await tab(1).click();
      await enter('echo "one-$first"');
      await printed.getByText('one-42').first().waitFor();
      await look(page, picture('terminal-tabs'));
      await page.reload();
      await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
      await printed.getByText('one-42').first().waitFor({ timeout: START });
      await terminal.locator('.xterm-helper-textarea').first().focus();
      await enter('echo "still-$first"');
      await printed.getByText('still-42').first().waitFor();
      await page.keyboard.press('F6');
      await button(page, 'Close all terminals').click();
      await terminal.waitFor({ state: 'detached' });
    });
  }

  async function portsAuto() {
    await check('a server on the machine is found, announced and opened with one click', async () => {
      const { enter, close } = await openTerminal();
      const program = `require("http").createServer((q,s)=>s.end("served "+q.url)).listen(${PORT})`;
      await enter(`(setsid node -e '${program}' >/dev/null 2>&1 &)`);
      const open = log(page).getByRole('button', { name: `Open port ${PORT}` });
      await open.waitFor({ timeout: START });
      await look(page, picture('ports-found'));
      const [preview] = await Promise.all([page.context().waitForEvent('page'), open.click()]);
      // The first visit waits for the certificate.
      await preview.getByText('served /').waitFor({ timeout: START });
      address = new URL(preview.url());
      assert.equal(address.protocol, 'https:');
      assert.ok(address.hostname.startsWith(`${PORT}-`), 'the name does not begin with the port');
      await preview.close();
      await close();
    });
  }

  async function portsPrivate() {
    await check('a private port is refused to somebody who is not signed in', async () => {
      assert.ok(address, 'needs the step ports-auto before it');
      const refused = await fetch(address, { redirect: 'manual' });
      assert.equal(refused.status, 401);
      assert.doesNotMatch(await refused.text(), /served/);
      const navigated = await fetch(address, {
        redirect: 'manual',
        headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' },
      });
      assert.equal(navigated.status, 303);
      assert.equal(new URL(navigated.headers.get('location')).origin, new URL(WEB_URL).origin);
      const { grants } = await api('GET', access());
      for (const { id, kind } of grants) if (kind === 'page') await api('DELETE', `${access()}/${id}`);
    });
  }

  const fingerprintOf = (key) =>
    `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
  const connect = async (config, fingerprint) => {
    const client = new ssh2.Client();
    await new Promise((resolve, reject) => {
      client.once('ready', resolve).once('error', reject);
      client.connect({
        ...config,
        readyTimeout: START,
        hostVerifier: (key) => fingerprintOf(key) === fingerprint,
      });
    });
    // Being cut off is one of the things to see.
    client.on('error', () => undefined);
    return client;
  };
  const run = (client, command) =>
    new Promise((resolve, reject) => {
      client.exec(command, (error, channel) => {
        if (error) {
          reject(error);
          return;
        }
        let out = '';
        channel.on('data', (data) => (out += data)).on('close', () => resolve(out.trim()));
      });
    });

  async function sshEndpoint() {
    await check('SSH leads to the directory of the session, and is cut when it is taken back', async () => {
      const opened = await api('POST', `/sessions/${session()}/ssh`);
      const { host, port, hostKey } = opened.server;
      const server = { host, port };
      const client = await connect({ ...server, username: opened.username }, hostKey.fingerprint);
      assert.equal(await run(client, 'pwd'), opened.directory);
      const names = await new Promise((resolve, reject) => {
        client.sftp((error, sftp) => {
          if (error) reject(error);
          else sftp.readdir('.', (failed, list) => (failed ? reject(failed) : resolve(list)));
        });
      });
      assert.ok(Array.isArray(names));
      const cut = once(client, 'close');
      const since = performance.now();
      await api('DELETE', `${access()}/${opened.grant.id}`);
      await cut;
      done(`cut ${Math.round(performance.now() - since)} ms after it was asked for`);
      await assert.rejects(connect({ ...server, username: opened.username }, hostKey.fingerprint));

      // A key made here, which nothing else has.
      const key = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'hosted check' });
      const mine = async (method, path, body) =>
        page.evaluate(
          async ([method, path, body]) => {
            const { csrfToken } = await (await fetch('/api/v1/me')).json();
            const response = await fetch(`/api/v1/me/ssh-keys${path}`, {
              method,
              headers: { 'x-csrf-token': csrfToken, ...(body && { 'content-type': 'application/json' }) },
              ...(body && { body: JSON.stringify(body) }),
            });
            if (!response.ok) throw new Error(`${method} ssh-keys answered ${response.status}`);
            return response.status === 204 ? null : response.json();
          },
          [method, path, body],
        );
      const { id } = await mine('POST', '', { publicKey: key.public });
      let there = true;
      const remove = async () => {
        if (there) await mine('DELETE', `/${id}`);
        there = false;
      };
      undo.push(['the SSH key', remove]);
      const byKey = { ...server, username: session(), privateKey: key.private };
      const second = await connect(byKey, hostKey.fingerprint);
      assert.equal(await run(second, 'pwd'), opened.directory);
      const gone = once(second, 'close');
      await remove();
      await gone;
    });
  }

  return { terminalTabs, portsAuto, portsPrivate, sshEndpoint };
}
