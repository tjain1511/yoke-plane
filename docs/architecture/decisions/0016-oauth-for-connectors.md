# 0016 · OAuth sign-in for connectors

**Status:** accepted · 2026-12-29 · refines [0012](0012-connector-gateway.md)

**Context.** Many remote MCP servers accept no pasted token: people sign in at the server's own authorization server, and its tokens last for minutes or hours. The MCP authorization specification describes this with OAuth 2.1. Two things are easy to get wrong. A sign-in that ends in somebody else's browser links the wrong account. A refresh token that rotates works once, so two gateways that use it at the same time end the sign-in.

**Decision.**

1. **Discovery.** Only from the connector's address: its `WWW-Authenticate` answer or the well-known path gives the protected resource metadata (RFC 9728), and that names the authorization server (RFC 8414, or OpenID Connect discovery). The resource must be the connector's own address or a path above it, the issuer must be exactly the one that was asked, and PKCE with S256 is required. Tokens are asked for with `resource` (RFC 8707).
2. **Client.** The platform registers itself at the first sign-in when the server allows it (RFC 7591), as one public client for each connector where possible. Otherwise an admin enters a client ID, with a secret if there is one. A client is only used with the issuer it was first used with. How an entered secret is sent (body or HTTP Basic) is not asked: the platform uses what the server offers, and after `invalid_client` it tries the other offered way once, also for renewal and revocation. That is safe for a code or a refresh token that works once, because a server proves the client before it looks at them (RFC 6749, 4.1.3); after any other answer nothing is sent again. A server that names no way gets HTTP Basic, which is the default of RFC 8414, and then the body. Basic credentials are encoded only where the form encoding needs it, because some servers do not decode them.
3. **State.** 256 random bits, stored as a hash, for ten minutes, bound to the user, organization, connector, issuer and client. Reading it deletes it. The browser that comes back must be signed in to the product as the user who started. The PKCE verifier is an HMAC of the state with a key of the api, so it is stored nowhere.
4. **Grant.** Access token, refresh token, expiry and scopes are one value in the secret store, referenced by the same `connector_credentials` row as a pasted token. So "per user" and "one for the organization", removal and membership rules are the same as for every other credential.
5. **Renewal in the gateway.** Thirty seconds before the end, or after a `401`, which a server gives before it runs anything. The row of the credential is locked with `FOR NO KEY UPDATE` from reading the refresh token until the next one is stored, in one transaction, and the version of the secret tells whoever waited that somebody else was first. Inside a process the callers share one renewal. The call is then decided again and sent once more, never twice.
6. **An ended sign-in** is marked on the row. Calls are refused with the code `sign_in_required` without asking the connector or its server again. A server that is down marks nothing: the call fails as `upstream_error` and the next one tries again.
7. **Removal** deletes the value here first and commits. Then the api revokes the tokens at the server (RFC 7009) when it offers that, for at most ten seconds, and audits the outcome.
8. **Every request** of this goes through one bounded client: public https addresses only unless private ones are allowed, checked again when connecting, no redirects, at most 256 KiB and 10 seconds each.

**Alternatives.** _An advisory lock_ for the renewal: the same effect with a second name for the thing that is locked, and nothing to show who holds it. _Locking in a short transaction and renewing outside of it_, with a lease: no database connection is held during the request, but a gateway that dies with the new token in memory looks the same as one that is slow. The request is limited to ten seconds and to four at a time in each gateway, so a held connection is the smaller problem. _Renewing in the background:_ renews for people who never come back. _The SDK's own OAuth client:_ keeps state for one user in one process and follows redirects. _Sending the browser's callback to the web app:_ would put the code into page scripts.

**Consequences.**

- Servers without protected resource metadata, which implement the first version of the specification, are refused with a reason. So are servers without PKCE, and token types other than bearer.
- If the connection breaks after the server rotated a refresh token and before its answer arrives, the sign-in is lost and has to be made again. No client can avoid that.
- A new client, entered or registered, ends the sign-ins that were made with the old one.
- Changing `YOKE_PUBLIC_URL` changes the redirect address. Registered clients then stop working until an admin resets the client.
- Whoever holds the database and the api's keys can use the tokens, as with every other stored credential.
- Verified against a small authorization server of our own only. No real provider has been tried (blocker B7).
