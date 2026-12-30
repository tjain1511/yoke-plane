// Steps of `HOSTED_CHECK=experience` for connections to real services. The connections are there already,
// because the other side has to trust them first: HOSTED_CONNECTIONS names them, as in `aws=<name>,vault=<name>`.
// A step gives its session one of them, and takes it away again. No value is printed, only what it leads to.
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
  `curl -s -H "X-Vault-Token: $VAULT_TOKEN" "$VAULT_ADDR/v1/auth/token/lookup-self" | ` +
  `node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>console.log("ttl",JSON.parse(t).data.ttl))'`;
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
        assert.match(answer, /ttl \d+/);
        assert.ok(Number(/ttl (\d+)/.exec(answer)[1]) <= source.config.tokenSeconds, answer);
      });
      await eventually('the end of the token in the audit log', START, async () => {
        const { items } = await api('GET', '/audit?limit=50');
        return items.some(
          ({ action, targetId, detail }) =>
            action === 'secret_source.end' && targetId === source.id && detail.how === 'revoked',
        );
      });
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
  return { awsRole, vault, leak };
}
