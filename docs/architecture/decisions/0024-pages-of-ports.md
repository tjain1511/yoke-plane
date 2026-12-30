# 0024 · Ports open as pages at a host name of their own

**Status:** accepted · 2026-12-29 · builds on [0018](0018-remote-access-relay.md) · the names, the link and who may follow it are changed by [0038](0038-ports-in-one-click.md)

**Context.** The relay carries a port as one TCP connection over a WebSocket. A browser cannot navigate to that, and a page needs many connections: assets, requests of its scripts, a WebSocket that reloads it. What it shows was written by an agent, so it must not run at the address of the product, where its scripts could act as the person who looks.

**Decision.**

1. **The api gets a front for HTTP.** `YOKE_PORTS_URL` names it, for example `http://ports.localhost:8080`. Each opened port has the host name `<grant ID>.<that host>`, so the browser's own rules separate it from the product and from other pages. Without the setting nothing changes: the offer `page` is refused with `not_configured`. The api does not start when the name is an IP address or shares a parent name with `YOKE_PUBLIC_URL`, because cookies would then cross.
2. **A page is a grant.** `POST …/sessions/:id/pages` makes a grant of the kind `page`, with the checks, limits, clocks and triggers of any port. It allows many connections until it ends. Each connection is a grant of the kind `port` that points to it and goes through the relay as before, so the runtime did not change, and whatever ends the page cuts all of them.
3. **The link holds no secret.** The web app links to `GET …/pages/:grantId/open` on the product's address. That needs the sign-in that opened the port, makes a ticket (single use, 30 seconds, only its hash stored) and redirects to `/.yoke/open?ticket=…` at the page's host. There the ticket becomes an `HttpOnly`, `SameSite=Lax` cookie of that host only, and the browser goes on to `/`. What can stay in a history or a proxy's log is a used ticket, which 0018 accepts too.
4. **Pages do not reach each other.** They are one site to a browser, which therefore sends the cookie along. The front lets a request pass when `Sec-Fetch-Site` says that it comes from the page itself, or when it is a navigation with `GET`. A WebSocket needs the `Origin` of the page.
5. **The server on the machine sees a local browser.** `Host`, `Origin` and `Referer` say `localhost:<port>`, because development servers refuse other names. The platform's cookie is taken out. In answers, redirects to `localhost:<port>` are turned back, `Domain` is removed from cookies, and `Strict-Transport-Security` is dropped.
6. **The audit log has the page**: opened, connected, ended, with the bytes of its connections. No addresses and no content.

**Alternatives.** _A path below the product's address:_ no DNS or certificate needed, but the page would run with the product's origin; a sandboxed frame prevents that and breaks most applications. _A program on the user's computer:_ works for any protocol, and needs an installation; M7-02 may bring one. _The provider's preview addresses:_ cannot be cut in time and differ for each provider (0018).

**Consequences and limits.**

- HTTP and WebSockets only. Other protocols have the `port` route of 0018.
- An installation needs a wildcard DNS name and certificate, best below a domain of its own. The Compose stack needs neither, since browsers find every name below `localhost` on the same machine. Safari may not. The hosted stack has both since 0038.
- With several api processes each connection of a page needs what 0018 says about `YOKE_API_INSTANCE_URL`.
- Every new connection costs a round trip to the machine. Idle ones are used again for two seconds; a page has at most 32 at once.
- Pages with absolute addresses of `localhost` in their content are not rewritten.
- A page can set cookies for the parent name, which other pages then receive. They cannot read or replace the platform's cookie of another page, but could hide it. That is the reason for not sharing the parent with anything else.
- Connections that are cut at the very end of a page may miss from its byte count.
