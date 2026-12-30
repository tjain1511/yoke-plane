// Steps of `HOSTED_CHECK=experience` for connections to real services. The connections are there already,
// because the other side has to trust them first: HOSTED_CONNECTIONS names them, as in `aws=<name>,vault=<name>`.
// A step gives its session one of them, and takes it away again. `vpn=<name>` also needs HOSTED_VPN_PAGE,
// an http address that is reached only through that network. No value is printed, only what it leads to.
import assert from 'node:assert/strict';
import { log, send } from './real-browser.mjs';

const START = 90_000;
/** Signs one request with the keys of the profile, as the AWS CLI would. Prints who AWS says it is. */
const WHO = `node -e '
const { execSync } = require("child_process"), fs = require("fs");
const config = fs.readFileSync(process.env.AWS_CONFIG_FILE, "utf8");
const run = config.split("[profile yoke]")[1].match(/credential_process = (.*)/)[1];
const k = JSON.parse(execSync(run)), region = process.env.AWS_REGION;
const out = execSync("curl -s --config -", { input: [
  "url = \\"https://sts." + region + ".amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15\\"",
  "aws-sigv4 = \\"aws:amz:" + region + ":sts\\"",
  "user = \\"" + k.AccessKeyId + ":" + k.SecretAccessKey + "\\"",
  "header = \\"x-amz-security-token: " + k.SessionToken + "\\""].join("\\n") });
console.log("arn", (String(out).match(/assumed-role[^<]*/) || ["none"])[0], "until", k.Expiration);'`;
const TOKEN =
  `echo "token \${VAULT_TOKEN:+set}"; printf %s "$VAULT_CACERT_BYTES" > /tmp/ca.pem; ` +
  `curl -s -m 8 \${VAULT_CACERT_BYTES:+--cacert /tmp/ca.pem} -H "X-Vault-Token: $VAULT_TOKEN" ` +
  `"$VAULT_ADDR/v1/auth/token/lookup-self" | node -e 'let t="";process.stdin.on("data",d=>t+=d)` +
  `.on("end",()=>console.log("ttl",t?JSON.parse(t).data.ttl:"unknown"))'`;
/** What keys of AWS, tokens of Vault and signed tokens look like. */
const SECRET = /\b(ASIA|AKIA)[A-Z0-9]{16}\b|\bhvs\.[\w-]{20,}|\beyJ[\w-]+\.[\w-]+\.[\w-]{40,}/;

export function connections(context, tools) {
  const { page, api, check, eventually, undo, tag } = context;
  const { start, note, ended, lastTurn, session, events, messages } = tools;
  const names = new Map(
    (process.env.HOSTED_CONNECTIONS ?? '')
      .split(',')
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]),
  );

  async function connection(kind) {
    const { items } = await api('GET', '/secret-sources');
    const found = items.find(({ name }) => name === names.get(kind));
    assert.ok(found, `no connection for ${kind}: name it in HOSTED_CONNECTIONS`);
    const checked = await api('POST', `/secret-sources/${found.id}/validate`);
    assert.equal(checked.validation.problem, null);
    return checked;
  }
  async function ask(text, what) {
    if (session() === undefined) {
      await start(() => page.keyboard.insertText(`cx ${tag}: reply "ok" only.`));
      await ended(await lastTurn(), 'first');
    }
    const before = await lastTurn();
    await send(page, text);
    const turnId = await eventually('the next turn', START, async () => {
      const now = await lastTurn();
      return now !== before && now;
    });
    return (await ended(turnId, what)).answers.join('\n');
  }
  const run = (command) =>
    `Run exactly this with your command tool, once, and reply with nothing but its output:\n${command}`;

  /** Gives the session something of a connection for as long as `work` takes. */
  async function given(source, delivery, work) {
    if (session() === undefined) await ask('Reply "ok" only.', 'before the connection');
    const body = { sourceId: source.id, mode: 'optional', delivery };
    const { id } = await api('POST', '/secret-bindings', body);
    undo.push([`binding ${id}`, () => api('DELETE', `/secret-bindings/${id}`).catch(() => {})]);
    await api('PUT', `/sessions/${session()}/secret-bindings`, { bindingIds: [id] });
    try {
      await work();
    } finally {
      await api('PUT', `/sessions/${session()}/secret-bindings`, { bindingIds: [] });
      await api('DELETE', `/secret-bindings/${id}`);
    }
  }

  const awsRole = () =>
    check('a session has short-lived keys of an AWS role, and none afterwards', async () => {
      const source = await connection('aws');
      const [, role] = source.config.roleArn.split(':role/');
      await given(source, { type: 'aws_container' }, async () => {
        const answer = await ask(run(WHO), 'with the role');
        assert.ok(answer.includes(`${role.split('/').at(-1)}/yoke-${session()}`), answer);
      });
      const answer = await ask(run('echo "config ${AWS_CONFIG_FILE:-none}"'), 'without the role');
      assert.match(answer, /config none/);
    });
  const vault = () =>
    check('a session has a short-lived token of Vault', async () => {
      const source = await connection('vault');
      await given(source, { type: 'vault_token' }, async () => {
        const answer = await ask(run(TOKEN), 'with the token');
        assert.match(answer, /token set/);
        // A Vault that lets in only the installation cannot be asked from the machine.
        const ttl = /ttl (\d+|unknown)/.exec(answer)?.[1];
        if (ttl === 'unknown')
          note('the machine does not reach Vault itself, so its token was not tried there');
        else assert.ok(Number(ttl) <= source.config.tokenSeconds, answer);
      });
      if (source.config.engine === 'kv2' && process.env.HOSTED_VAULT_FIELD) {
        const variables = { CX_VALUE: process.env.HOSTED_VAULT_FIELD };
        await given(source, { type: 'environment', variables }, async () => {
          const answer = await ask(run('echo "length ${#CX_VALUE}"'), 'with a stored value');
          assert.match(answer, /length [1-9]/);
        });
      }
      await eventually('the end of the token in the audit log', START, async () => {
        const { items } = await api('GET', '/audit?limit=50');
        return items.some(
          ({ action, targetId, detail }) =>
            action === 'secret_source.end' && targetId === source.id && detail.how === 'revoked',
        );
      });
    });
  const REACH = `curl -s -m 8 -o /dev/null -w 'page %{http_code}' ${process.env.HOSTED_VPN_PAGE}; echo`;
  const vpn = () =>
    check('a machine reaches a private page through its network, and not without it', async () => {
      assert.match(process.env.HOSTED_VPN_PAGE ?? '', /^http:\/\/[\w.:/-]+$/);
      const source = await connection('vpn');
      assert.match(await ask(run(REACH), 'without the network'), /page 000/);
      const networks = () => api('GET', `/sessions/${session()}/networks`).then(({ items }) => items);
      await given(source, { type: 'private_network', required: true }, async () => {
        assert.match(await ask(run(REACH), 'with the network'), /page 200/);
        const [joined] = await networks();
        assert.equal(joined?.state, 'connected');
        // Whether it could be read. The key itself must not get into the conversation.
        const readable = `if wg show all private-key >/dev/null 2>&1; then echo readable; else echo closed; fi`;
        const root = `if sudo -n true 2>/dev/null; then echo root; else echo "no root"; fi`;
        const answer = await ask(run(`${readable}; ${root}`), 'whether the key is closed');
        assert.match(answer, /closed\s+no root/);
      });
      await eventually(
        'the machine to leave the network',
        START,
        async () => (await networks()).length === 0,
      );
      assert.match(await ask(run(REACH), 'after leaving'), /page 000/);
    });
  const leak = () =>
    check('no key and no token is in what the product shows and wrote down', async () => {
      const answer = await ask(
        run(`ls -d ~/.yoke/aws/* .yoke/aws/* 2>/dev/null; env | grep -cE '^(VAULT_|AWS_)'; echo end`),
        'after everything',
      );
      note(`left on the machine: ${JSON.stringify(answer)}`);
      assert.match(answer, /^0\s+end$/m);
      const written = [await events(), await messages(), await api('GET', '/audit?limit=100')];
      const found = SECRET.exec(JSON.stringify(written) + (await log(page).innerText()));
      assert.equal(found && `${found[0].slice(0, 4)}…`, null);
    });
  return { awsRole, vault, vpn, leak };
}
