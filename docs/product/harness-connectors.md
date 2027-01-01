# Connectors that the harness connects to

Most MCP servers work as a [connector](../development/setup.md#connectors) through the gateway. Some admit only programs that they know, such as Claude Code. For those the harness itself can connect, and you still sign in only once. This works with Claude Code and Antigravity. Each of them needs a sign-in of its own.

## Add one

An administrator turns on **Connectors that the harness connects to** under **Settings → Rules and limits** first. It is off because the platform then keeps an access that the server gave to the vendor's program for each person. Check that the terms of the server allow that.

Then add a connector under **Settings → Connectors**, enter its address and choose **The harness** under **Who connects**. **Check the address** says what the server wants. It cannot say whether a server refuses unknown programs: that shows at the first sign-in.

## Sign in

1. On the page of the connector, press **Sign in**, then **Start**.
2. Open the page of the server with the button, and allow the access.
3. Your browser ends at a page that cannot be opened, at `http://localhost…`. Copy its whole address and paste it. With Antigravity it ends at a page with a code: copy the code.

All your sessions with that harness that have the connector use this sign-in, and nobody else's do. It is renewed by itself. When the server ends it, the chat says so, and **Sign in again** is in the same place.

## Keep a sign-in from a machine

If you signed in to a server by hand in a terminal of a session (`claude mcp login`, or `/mcp` in `agy`), open **Connectors** in the panel of that session and press **Use a sign-in in all my sessions**. Look at the name and the address before you choose one. The machine has to run.

Afterwards remove the server from the program on that machine, without signing out at the server: many servers end a sign-in that two places renew.

## With Antigravity

- Its program shows its [terms of service](https://antigravity.google/terms) before it can sign in, and the platform goes on for you. The dialog says so. It never agrees to Google using your data to improve Antigravity.
- An access that ends while the agent works is not replaced before your next message. The chat says so.
- It does not tell which tools only read, so a rule that allows reading tools changes nothing, and in the mode Plan all of them count as writing.

## What is different from other connectors

- Its tools have the same rules, and ask by default. They are called by the name of the connector.
- Calls do not pass the gateway. The audit log has them as the harness reports them.
- The agent on your machine could read the access. It ends after a while, and machines never get what renews it.
- **Sign out** deletes what is stored here. The server is not told: to end it there at once, remove the program among the connected apps of your account.
