// Real Claude Code in the web app (`e2e/run.sh --live-harness`): a member adds their login, starts a
// session and answers a question of the agent. Then it calls a connector.
// Uses the plan of the login: three short turns.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  acceptTokens,
  addMarkerConnector,
  button,
  chooseAgent,
  chooseMode,
  content,
  done,
  log,
  look,
  run,
  send,
  signIn,
  startSession,
  WEB_URL,
} from './real-browser.mjs';
import { openChoices } from './session-panel.mjs';

const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
assert.ok(token, 'needs CLAUDE_CODE_OAUTH_TOKEN');
/** For one turn of a real model. */
const TURN = 120_000;

async function walk(browser) {
  const page = await signIn(browser, 'member');
  await page.goto(`${WEB_URL}/o/acme/settings/harness-accounts?new=claude-code`);
  const adding = page.getByRole('dialog', { name: 'Add a harness account' });
  await adding.getByRole('radio', { name: 'Stored subscription' }).click();
  await adding.getByRole('textbox', { name: 'Label' }).fill('My Claude plan');
  await adding.getByRole('textbox', { name: 'Token' }).fill(token);
  await adding.getByRole('button', { name: 'Add account' }).click();
  await button(page, 'Rotate My Claude plan').waitFor();
  const kept = await page.evaluate(
    (secret) =>
      JSON.stringify([
        { ...globalThis.localStorage },
        { ...globalThis.sessionStorage },
        globalThis.location.href,
        globalThis.document.documentElement.outerHTML,
      ]).includes(secret),
    token,
  );
  assert.equal(kept, false, 'the page still holds the token');
  done('added a harness account, and the page kept nothing of the token');

  await startSession(
    page,
    'Without tools: explain in at most 80 words what `uname -a` prints. Use one heading, a bullet list and one fenced shell example.',
    {
      title: 'A look around the machine',
      prepare: async () => {
        await chooseAgent(page, 'Claude Code');
        await chooseMode(page, 'Ask');
      },
    },
  );
  await log(page).locator('pre').first().waitFor({ timeout: TURN });
  await button(page, 'Send').waitFor({ timeout: TURN });
  await content(page).getByText('Claude Code', { exact: true }).first().waitFor();
  done('started a session with Claude Code and saw its answer');

  await send(page, 'Now run `uname -a` with your shell tool, and tell me in one sentence what it says.');
  await button(page, 'Allow').waitFor({ timeout: TURN });
  await look(page, 'm2-real-claude-approval');
  await button(page, 'Allow').click();
  const card = button(page, /Bash.*Allowed.*Done/);
  await card.waitFor({ timeout: TURN });
  await button(page, 'Send').waitFor({ timeout: TURN });
  await card.click();
  // The newest message is in view again after this, with the result of the command above it.
  await page.mouse.move(720, 400);
  await page.mouse.wheel(0, 5000);
  await page.waitForTimeout(500);
  await look(page, 'm2-real-claude-tool');
  done('allowed a command, and it ran');

  await page.reload();
  await card.waitFor();
  await look(page, 'm2-real-claude-reloaded');
  done('a reload shows the same conversation');

  const session = page.url();
  const markerToken = `member-${randomUUID()}`;
  await acceptTokens({ member: markerToken });
  await addMarkerConnector(page, { access: 'Only me', token: markerToken });
  await page.goto(session);
  const marker = { name: 'Marker', exact: true };
  const connectors = await openChoices(page, 'Connectors');
  await connectors.getByRole('checkbox', marker).click();
  await connectors.getByRole('checkbox', { ...marker, checked: true }).waitFor();
  await send(
    page,
    'Call the MCP tool marker__whoami_marker once, with {"marker":"claude"}, and reply with its result only.',
  );
  await page.getByText('Only you can answer: this is your session.').waitFor({ timeout: TURN });
  await look(page, 'm3-real-claude-gateway-approval');
  await button(page, 'Allow').click();
  const call = log(page).getByRole('button', { name: /whoami_marker/ });
  await button(page, /Marker ?\/ ?whoami_marker.*Allowed.*Done/).waitFor({ timeout: TURN });
  await button(page, 'Send').waitFor({ timeout: TURN });
  assert.equal(await call.count(), 1);
  await call.click();
  await log(page).getByText('marker:member:claude').first().waitFor();
  await look(page, 'm3-real-claude-gateway-call');
  done('added a connector to the running session, and one card shows the question and the call');

  await content(page)
    .getByRole('button', { name: /^More options for/ })
    .click();
  await page.getByRole('menuitem', { name: 'End session…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'End session' }).click();
  await log(page).getByText('The machine was shut down').waitFor({ timeout: 60_000 });
  done('ended the session');
}

await run(walk);
