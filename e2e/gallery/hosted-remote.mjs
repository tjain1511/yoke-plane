// Steps of `HOSTED_CHECK=experience` for the ways to the machine of a session: `terminal-tabs`,
// `ports-auto`, `ports-private` (after `ports-auto`) and `ssh-endpoint`. Started by hosted-work.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { get } from 'node:https';
import { connect as connectTcp } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { performance } from 'node:perf_hooks';
import { URL } from 'node:url';
import ssh2 from 'ssh2';
import { button, done, log, look, WEB_URL } from './real-browser.mjs';

const START = 90_000;
const PORT = 4173;

export function remote(
  { page, api, check, picture, tag, undo },
  { openTerminal, session, start, ended, lastTurn },
) {
  const access = () => `/sessions/${session()}/access`;
  let address;
  const since = (at) => Math.round(performance.now() - at);
  /** The first step of a visit: undefined for a certificate that fits the name, or why there is none. */
  const certificate = async (host) => {
    const asked = performance.now();
    const socket = connectTls({ host, port: 443, servername: host, timeout: START });
    const refusal = await new Promise((resolve) => {
      socket.once('secureConnect', resolve).once('error', resolve);
      socket.once('timeout', () => resolve(new Error('nobody answered')));
    });
    socket.destroy();
    return { refusal, ms: since(asked) };
  };

  /** One session for all of them, which begins with one short turn. */
  async function begin() {
    if (session() !== undefined) return;
    await check('a session for the ways to its machine is ready', async () => {
      await start(() => page.keyboard.insertText(`ra ${tag}: reply "ok" only.`));
      await ended(await lastTurn(), 'first');
    });
  }

  async function terminalTabs() {
    await begin();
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
      await terminal.locator('.xterm-screen:visible').click();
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
    await begin();
    await check('a server on the machine is found, announced and opened with one click', async () => {
      const { enter, close } = await openTerminal();
      const program = `require("http").createServer((q,s)=>s.end("served "+q.url)).listen(${PORT})`;
      await enter(`(setsid node -e '${program}' >/dev/null 2>&1 &)`);
      const open = log(page).getByRole('button', { name: `Open port ${PORT}` });
      await open.waitFor({ timeout: START });
      await look(page, picture('ports-found'));
      // Playwright waits for the end of a navigation before it looks at a page. The page that opened it can.
      await page.evaluate(() => {
        const open = globalThis.open.bind(globalThis);
        globalThis.open = (...given) => (globalThis.opened = open(...given));
      });
      const clicked = performance.now();
      const opens = page.context().waitForEvent('page', { timeout: START });
      opens.catch(() => undefined);
      await open.click();
      await page.waitForTimeout(2_000);
      const words = await page.evaluate(() => globalThis.opened.document.body.innerText).catch(String);
      done(`${since(clicked)} ms after the click the tab says ${JSON.stringify(words)}`);
      // The first visit waits for the certificate.
      const preview = await opens;
      await preview.getByText('served /').waitFor({ timeout: START });
      done(`the first visit took ${since(clicked)} ms`);
      const again = performance.now();
      await preview.reload();
      await preview.getByText('served /').waitFor();
      done(`the next one took ${since(again)} ms`);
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
      // As a browser goes there, which `fetch` cannot say.
      const [navigated] = await once(
        get(address, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' } }),
        'response',
      );
      navigated.resume();
      assert.equal(navigated.statusCode, 302);
      assert.equal(new URL(navigated.headers.location).origin, new URL(WEB_URL).origin);
      const { grants } = await api('GET', access());
      for (const { id, kind } of grants) if (kind === 'page') await api('DELETE', `${access()}/${id}`);
      const ended = await fetch(address, { redirect: 'manual' });
      assert.doesNotMatch(await ended.text(), /served/);
      done(`after its end the page answers ${ended.status}`);
    });
    await check('only names of open pages get a certificate', async () => {
      const share = () => api('POST', `/sessions/${session()}/pages`, { port: PORT + 1 });
      const dead = await share();
      const { hostname } = new URL(dead.address);
      await api('DELETE', `${access()}/${dead.id}`);
      const unknown = hostname.replace(/^\d+-[^.]{16}/, `${PORT + 1}-aaaaaaaaaaaaaaaa`);
      for (const [what, name] of Object.entries({ 'a page that ended': hostname, 'no page': unknown })) {
        const { refusal, ms } = await certificate(name);
        assert.ok(refusal, `${what} got a certificate`);
        done(`the name of ${what} was refused after ${ms} ms (${refusal.code ?? refusal.message})`);
      }
      // The same name again, which shows that the refusals were not about something else.
      const open = await share();
      assert.equal(new URL(open.address).hostname, hostname);
      const { refusal, ms } = await certificate(hostname);
      await api('DELETE', `${access()}/${open.id}`);
      assert.equal(refusal, undefined);
      done(`a new certificate took ${ms} ms`);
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

  /**
   * The client of OpenSSH, as editors start it: a script right behind the request, whose input stays open,
   * and beside it a way to a port of the machine.
   */
  async function likeAnEditor({ server, username }) {
    const [proxy, there] = [42_022, PORT + 2];
    const options = ['StrictHostKeyChecking=no', 'UserKnownHostsFile=/dev/null', 'LogLevel=ERROR'];
    const program = spawn('ssh', [
      ...['-T', '-D', `127.0.0.1:${proxy}`, '-p', `${server.port}`],
      ...options.flatMap((option) => ['-o', option]),
      `${username}@${server.host}`,
    ]);
    try {
      let out = '';
      program.stdout.on('data', (data) => (out += data));
      const serve = `require("http").createServer((q,s)=>s.end("through "+q.url)).listen(${there},()=>console.log("serves"))`;
      program.stdin.write(
        `cat <<END\nstarted\nEND\nnode -e '${serve}' &\nwhile sleep 1; do echo tick; done\n`,
      );
      const from = performance.now();
      while (!/serves/.test(out) || !/tick/.test(out)) {
        assert.equal(program.exitCode, null, 'ssh ended');
        assert.ok(since(from) < START, `ssh printed only ${JSON.stringify(out)}`);
        await page.waitForTimeout(100);
      }
      const socket = connectTcp(proxy, '127.0.0.1');
      socket.write(Uint8Array.of(5, 1, 0));
      await once(socket, 'data');
      socket.write(Uint8Array.of(5, 1, 0, 1, 127, 0, 0, 1, there >> 8, there & 255));
      const [answer] = await once(socket, 'data');
      assert.equal(answer[1], 0, 'the port could not be reached');
      socket.write('GET /socks HTTP/1.0\r\n\r\n');
      let text = '';
      for await (const data of socket) text += data;
      assert.match(text, /through \/socks/);
      done('a script and a port through `ssh -T -D`, as an editor uses them');
    } finally {
      program.kill();
    }
  }

  async function sshEndpoint() {
    await begin();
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
      const shown = (await api('GET', access())).grants.find(({ id }) => id === opened.grant.id);
      assert.deepEqual(shown?.ssh, { by: 'name', key: null, connections: 1 });
      await likeAnEditor(opened);
      const cut = once(client, 'close');
      const asked = performance.now();
      await api('DELETE', `${access()}/${opened.grant.id}`);
      await cut;
      done(`cut ${since(asked)} ms after it was asked for`);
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
      const { grants } = await api('GET', access());
      assert.ok(grants.some(({ ssh }) => ssh?.by === 'key' && ssh.connections === 1));
      done('the session shows both ways in, with their connections');
      const gone = once(second, 'close');
      await remove();
      await gone;
    });
  }

  return { terminalTabs, portsAuto, portsPrivate, sshEndpoint };
}
