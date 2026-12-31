# 0048 · Previews run apart from the product; artifacts stay with the vendor

**Status:** accepted for the previews, open for the artifacts of vendors · 2026-12-31 · asked for by the owner · builds on [0024](0024-pages-of-ports.md), [0037](0037-workspace-viewers.md), [0038](0038-ports-in-one-click.md)

**Context.** People want to look at what an agent made without downloading it: pages, films, tables, notebooks. A page is a program. Shown at the address of the product it could do everything that the person who looks can do. 0037 therefore never showed HTML. The owner also wants artifacts of Claude, and decided that the product is only a viewer: what an agent wrote is not shareable from here, and an artifact that a harness makes lives in the cloud of its vendor.

**Decision: previews.**

1. **HTML never has the origin of the product.** It is shown in a frame with `sandbox="allow-scripts allow-forms allow-popups allow-downloads"`, never with `allow-same-origin` and never with a right to lead the product elsewhere. The server sends the same as a `sandbox` rule in the Content-Security-Policy, so it also holds in a tab of its own. Every page has an opaque origin: no cookies, no storage, no service worker, nothing shared with another page.
2. **One host name for all of them**, `previews.` below `YOKE_PORTS_URL`. A name for each file would add nothing, because the origin is opaque already. It would cost a certificate at the first look, 6 to 11 seconds, from the same weekly limit as the pages of ports, and would write each one into the public logs of certificates. The `previews` host reads and sets no cookie and serves nothing else.
3. **What opens a file is in its address**, `/v/<token>/<file>`: encrypted by the api, for one person, one sign-in and one file, for 15 minutes. It says nothing to whoever reads it. Every request looks again at the sign-in, the membership, the session and the settings, so it ends with the access. There is no table of tokens.
4. **A page gets what is in its folder and below**: styles, scripts, pictures, fonts, sound, film and data, by a list of endings. Nothing above, nothing that begins with a dot, nothing of another type. An address for a picture opens that picture.
5. **The network of a page** is the setting `workspace.previewNetwork`, which can be locked. `media`, the default: pictures, fonts, styles and media from any https address, scripts from cdn.jsdelivr.net, cdnjs.cloudflare.com and unpkg.com. `closed`: nothing from outside. `open`: requests to any https address too. Forms go nowhere in each of them.
6. **A page can ask the product for one thing**: to copy text, and only while the browser itself knows of a click. It gets the colours of the product, and links to elsewhere open a new tab.
7. **Without `YOKE_PORTS_URL`** the text stands in the frame itself (`srcdoc`) with the same sandbox and rules. Then files next to the page do not load, a page longer than what is read at once has no preview, and the new tab leads to the workspace instead.
8. **What runs nothing needs none of this.** Pictures (an SVG as a picture too), PDF, sound and film come from the routes of 0037, now in parts (`Range`), so a player can jump and nobody holds a whole film. Tables, trees, notebooks and logs are drawn by the web app from text. HTML inside a notebook is not shown; its text is.
9. **Office files get a card with a download.** The libraries that draw them in a browser are large, draw them differently from what people have on their computers, and read a format with a long history of defects.

**Decision: no artifacts of our own.** The product keeps files of a session for those who can see the session. It has no published pages, no versions of them and no public links.

**What stays possible.** With `media` a page can tell another site what it holds, in the address of a picture, and with every setting by leading its own frame there. It holds what is in its folder. So whoever does not trust an agent with that folder chooses `closed`, which leaves only the second way. The page can also give away its own address: somebody else could then load the files of that folder until it ends, at most 15 minutes, or until the person signs out.

**Artifacts of vendors: what each one allows** (their documents and the pinned CLIs, 2026-12-31).

- **Claude Code** publishes to claude.ai with a tool that is built in ([artifacts](https://code.claude.com/docs/en/artifacts)). It needs no plugin and no skill. Two of its conditions are not met by a session here:
  - The vendor leaves artifacts off "when you run Claude Code with the `-p` flag" and "in the Agent SDK". The adapter runs `-p`. The setting `enableArtifact` cannot turn them on: `true` is "the same as leaving the key unset". No documented switch does. The pinned 2.1.358, run headless without a login and a network, lists no such tool.
  - They "require a session signed in with `/login`". Subscriptions are stored here as the token of `claude setup-token` (0032), and the CLI says of itself that such sessions "default to user:inference only".
  - `--strict-mcp-config` is not in the way: the vendor's documents say that the built-in server can still load. `--tools` does not affect MCP tools.
- **Codex** has [Sites](https://developers.openai.com/codex/sites): hosted websites that ChatGPT and Codex make. [Their documents](https://learn.chatgpt.com/docs/sites/creating-a-site) say that Sites has no management view of its own in the Codex CLI, which is there to edit and test the files. Nothing found says that the CLI or its app server, which the adapter uses, can publish one.
- **Antigravity** keeps conversations and artifacts private to its workspace, [without a public link](https://antigravity.google/docs/learn/knowledge-work/).

So nothing is built for this yet. The CLI also has environment variables with names about artifacts that no document explains; the product does not use them to get around what the vendor turned off. What is open: whether a real session with a stored subscription is offered the tools all the same, and whether the owner wants a second kind of sign-in for Claude, a full `/login` of its own for each installation, once the vendor supports artifacts headless.

**Consequences.** `YOKE_PORTS_URL` now also serves previews; an installation that has it needs nothing new, and the certificate of the one name is made at the first preview. The log of the proxy leaves out the path of previews. No migration.
