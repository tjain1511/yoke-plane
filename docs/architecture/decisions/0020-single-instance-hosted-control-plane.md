# 0020 · A hosted control plane on one machine, for verification

**Status:** accepted · 2026-12-29 · amended 2026-12-31 · resolves how B8 is worked on; the target topology in [infrastructure](../infrastructure.md) stays

**Context.** A session machine at a provider dials out to the control plane (0005) and cannot reach one on a laptop. The owner chose a small hosted instance with TLS over a tunnel. It has to be reachable from the internet, so nothing of the development stack that is public knowledge (the Dex users, the encryption key, the database passwords) may be on it.

**Decision.**

1. **One machine, one Compose file.** `deploy/compose/hosted.yaml` runs the production images. It is not an override of the development stack, so no development default can leak in: a missing value stops it. Rootless Podman of a user of its own runs it.
2. **Caddy is the only way in.** It has the only published ports (80, 443), gets its certificate from Let's Encrypt by itself, and passes a fixed list of paths on. `/metrics` and the gateway's internal routes are refused there, besides the services' own checks.
3. **One host name.** Everything is derived from `YOKE_PUBLIC_HOST`. The gateway is at `/gateway`, because `YOKE_GATEWAY_URL` may have a path (0015) and a second name would need a second certificate.
4. **Dex with one generated user.** The machine makes the administrator's password and stores its bcrypt hash. A one-shot service makes one organization owned by that user, and never touches roles again.
5. **Secrets are made on the machine**, once, into one file of mode 600, and kept by later runs.
6. **Images are built on the machine** from an archive of one commit. There is no registry to run or to log in to.

**Alternatives.** _A tunnel from the laptop:_ exposes a developer's machine and stops with it. _ECS, Kubernetes, a managed database:_ closer to production, and much more to set up and pay for before the question at hand, whether real machines and harnesses work with the product, is answered. _Building elsewhere and copying images:_ faster on the machine, but needs emulation on arm64 computers. _nginx with certbot:_ two programs and a timer for what Caddy does alone.

**Consequences.** No replica, no failover, and an upgrade interrupts for a minute or two; sessions reconnect. Whoever is root on the machine can read every stored credential. The database is as durable as the disk and the backups somebody makes. A name under `sslip.io` depends on that service, and moves with the address. This is not the shared production deployment: that one needs an identity provider with second factors, a managed database, and a key service for the encryption key.

**Amended 2026-12-31: sign-in with Google.** More people than the administrator have to sign in, and the product shall hold no password for them. Google is a connector of Dex, off until its client is set, so the api still knows one issuer and the administrator's password stays as the way in when Google is set up wrongly. An invitation alone decides who reaches an organization; Workspace domains can narrow who signs in at all. _The api talking to Google directly_ would bind the administrator to another identity and leave no other way in. _Accounts with passwords and emails in the product_ need stored passwords, resets and a mail service for people who have accounts already. How to set it up is in [hosted.md](../../development/hosted.md#sign-in-with-google).
