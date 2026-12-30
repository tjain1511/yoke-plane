# 0038 · Ports are found, opened in one click, and shared by a name

**Status:** accepted · 2026-12-30 · changes points 1 to 4 of [0024](0024-pages-of-ports.md) · builds on [0018](0018-remote-access-relay.md)

**Context.** With 0024 somebody had to know the number of a port, enter it, and look at it in the browser that opened it. On the hosted installation there were no pages at all, because nobody had set up a wildcard name and certificate. People expect that a server which an agent starts simply shows up, that its address works on their phone, and that they can show it to somebody.

**Decision.**

1. **The runtime says what listens.** It reads the table of listening sockets every two seconds and reports changes (`machine.report`): the ports that a loopback connection reaches and, where it may know it, the program. Ports of the runtime itself are left out. A machine that shares its system with others, as the local provider's do, reports only what runs below itself or in its own directory. The api stores the list with the machine and writes `ports.changed` once for each port that is new to a machine, so a server that restarts is not announced again.
2. **A page has a name of its own instead of the ID of its grant:** `<port>-<16 random characters>.<YOKE_PORTS_URL host>`. The name belongs to the port of the session: opened again, it is at the same address. Bookmarks, OAuth callbacks and certificates go on working.
3. **The address is the link.** Somebody without a cookie of the page is sent to `GET /api/v1/pages/<name>` on the product's address, which knows who they are, asks them to sign in if needed, and leads back with a ticket that works once. Whoever could open the port themselves may see it: its owner in any browser, and admins where `access.adminsMayOpen` says so. A page that does not exist and one that somebody may not see answer the same. A browser keeps its cookie only for as long as its own sign-in and rights last; the page goes on when the browser that opened it signs out.
4. **A page can be public.** It is private by default. `PATCH …/pages/:id` makes it public and private again; both are in the audit log. That needs the setting `access.publicPortsEnabled`, which is **off** until an admin turns it on. Turning it off ends public pages at once. A public page takes requests of other sites, since an API behind it may be meant for them, and still never gets the platform's cookies.
5. **Certificates are made at the first visit.** The proxy asks the api (`/internal/ports/certificate?domain=…`) whether a name belongs to an open page. Without that, anybody could use up the limits of the certificate authority with made-up names. The path is refused from outside.
6. **The hosted stack has pages without a setting:** `configure.sh` derives `ports-<public host>`. With a wildcard DNS service such as `sslip.io` every name below it leads to the same address, so there is nothing to set up. With a name of one's own it takes one wildcard DNS record.

**Alternatives.** _One wildcard certificate:_ needs access to the DNS of the domain, which a wildcard DNS service does not give, and one more credential in the installation. _Asking the machine for its ports only when somebody looks:_ no announcement, and a round trip for each look. _A link with a secret for sharing:_ it stays in histories and chats and cannot be taken back for one person; a public page says plainly what it is.

**Consequences and limits.**

- A certificate takes some seconds at the first visit. Let's Encrypt gives 50 new ones a week for each registered domain, and with a wildcard DNS service that is shared with its other users. Names are used again to save them. When the limit is reached, new ports show a certificate error until it passes; old ones and the product are not affected. A domain of one's own avoids that.
- The names of pages are in public certificate logs. They cannot be guessed, but they are not secret after the first visit. Private pages do not depend on it. It is a reason for public ones to be off by default.
- The default name is next to the product's, not below it, and both can share a parent. A page could then set a cookie for the parent name, which the product's address receives too. Requests that change something need a token besides the cookie, so nothing can be done with it, but a page can sign somebody out by hiding their cookie. Give pages a domain of their own (`YOKE_PORTS_HOST`) where agents run code that nobody trusts.
- A server that listens only on an address other than loopback is not reported.
- Half-closed connections are closed: a server that answers only after the end of the request's connection does not work.
