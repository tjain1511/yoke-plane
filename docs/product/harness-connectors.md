# Connectors that the harness connects to

Most MCP servers work as a [connector](../development/setup.md#connectors) through the gateway. Some admit only programs that they know, such as Claude Code. For those the harness itself can connect, and you still sign in only once. This works with Claude Code, Codex and Antigravity. Each of them needs a sign-in of its own.

## Add one

An administrator turns on **Connectors that the harness connects to** under **Settings → Rules and limits** first. It is off because the platform then keeps an access that the server gave to the vendor's program for each person. Check that the terms of the server allow that.

Then add a connector under **Settings → Connectors**, enter its address and choose **The harness** under **Who connects**. **Check the address** says what the server wants. It cannot say whether a server refuses unknown programs: that shows at the first sign-in.

### With an OAuth application of your own

Some servers let no program register itself; Slack is one. The page of the connector then says **This server needs an OAuth application of your own**, and asks for it before anybody can sign in:

1. Create an application at the provider. For Slack this is an internal app of your workspace, with its MCP access and PKCE turned on.
2. Give it the redirect address that the form shows, such as `http://localhost:28431/callback`. If it has another port already, enter that one in the form. Codex has a longer one than Claude Code, and for Antigravity it is always `https://antigravity.google/oauth-callback`. Where a connector is for several, the form shows each address, and the application needs all of them.
3. Enter its client ID, and its client secret if it has one. The secret is stored encrypted, is never shown again, and does not get to a machine.

Everybody who uses the connector signs in with this application. With Claude Code and Codex two people cannot sign in at the same moment, because the port is taken for that time.

## Sign in

1. On the page of the connector, press **Sign in**, then **Start**.
2. Open the page of the server with the button, and allow the access.
3. Your browser ends at a page that cannot be opened, at `http://localhost…` or `http://127.0.0.1…`. Copy its whole address and paste it. With Antigravity it ends at a page with a code: copy the code.

All your sessions with that harness that have the connector use this sign-in, and nobody else's do. It is renewed by itself. When the server ends it, the chat says so, and **Sign in again** is in the same place.

## Keep a sign-in from a machine

If you signed in to a server by hand in a terminal of a session (`claude mcp login`, `codex mcp login`, or `/mcp` in `agy`), open **Connectors** in the panel of that session and press **Use a sign-in in all my sessions**. Look at the name and the address before you choose one. The machine has to run.

If you signed in there with a client ID of your own, it is kept with the sign-in. One that cannot be renewed later is not kept, and the dialog says why.

Afterwards remove the server from the program on that machine, without signing out at the server: many servers end a sign-in that two places renew.

## With Antigravity

- Its program shows its [terms of service](https://antigravity.google/terms) before it can sign in, and the platform goes on for you. The dialog says so. It never agrees to Google using your data to improve Antigravity.
- An access that ends while the agent works is not replaced before your next message. The chat says so.
- It does not tell which tools only read, so a rule that allows reading tools changes nothing, and in the mode Plan all of them count as writing.

## What is different from other connectors

- Its tools have the same rules, and ask by default. They are called by the short name of the connector, which stays when you rename it. A new name keeps your sign-in and your rules.
- Calls do not pass the gateway. The audit log has them as the harness reports them.
- The agent on your machine could read the access. It ends after a while, and machines never get what renews it.
- **Sign out** deletes what is stored here. The server is not told: to end it there at once, remove the program among the connected apps of your account.
