# 0042 · Connections: the identity of the installation, and credentials that end with their turn

**Status:** accepted · 2026-12-30 · extends [0017](0017-dynamic-secret-sources.md)

**Context.** People want to set up AWS, Vault and private networks once, and have every allowed session reach them. Secret sources already did a part of it, but needed a long-lived key for AWS and for Vault, left what they made at Vault to end by itself, and gave AWS programs no region and no profile.

**Decision.**

1. **A connection is a secret source.** The same tables, routes and bindings, with more kinds and more ways to sign in. The web app says "Connections"; the API keeps `secret-sources`. A second model beside it would need its own bindings, conflicts and audit.
2. **The installation is an OpenID Connect issuer** at `<public address>/api/v1/identity`, with discovery and keys that everybody may read. It signs a token (RS256, five minutes) that says which organization and which connection asks, and for whom. AWS and Vault trust that instead of a stored credential. The key pair is made at first use, sealed with the key-encryption key in `identity_keys`, and wrapped again when that key changes. It belongs to no organization, so the table has no tenant.
3. **The subject names one connection:** `organization:<id>:connection:<id>`. A trust policy that compares it lets in nobody else on the same installation, whatever they enter as a role. The web app shows the policy to paste.
4. **Keys of AWS carry session tags** (organization, project, user, session) for CloudTrail and for policies, can be narrowed by a session policy, and never live longer than the setting `connections.maxCredentialSeconds`. AWS cannot call back keys that it gave out, so this setting is how long a stolen one works.
5. **AWS programs get a profile for one turn.** `AWS_CONFIG_FILE` names a file with the region, the default profile and a profile called `yoke`. Their `credential_process` asks the endpoint in the machine, whose address and token are only in the environment of the turn. No file ever holds a key, and the files are removed with the turn and when the runtime starts.
6. **A token of Vault is a delivery of its own** (`vault_token`): `VAULT_ADDR`, `VAULT_TOKEN`, `VAULT_NAMESPACE`. A token that an admin entered is never handed out: sessions get a new one below it.
7. **What a source made for a turn is written down as a lease**, with what it takes to end it in the secret store. The api ends leases when their turn is over or an admin disabled or removed the source. It finds them in the database, so it does not matter which process ran the turn. After ten failed attempts, or a refusal, the credential is left to end by itself, and the audit log says so.
8. **`connections.enabledKinds`** turns kinds off for the platform, an organization or a project, and can be locked. Turns that need such a connection fail with the reason.

**Alternatives.** _An access key for every role_ stays possible, for installations that AWS cannot reach. _Keys in `~/.aws/credentials`:_ outlive the turn. _Revoking in the worker:_ it has no code that talks to sources, and the api hears first that a turn ended.

**Consequences.**

- The public address of the installation is a part of every trust policy. Changing it breaks them.
- Vault needs the right `update` on `sys/leases/revoke` to end credentials of a dynamic path early when a token was entered. With AppRole or the identity of the installation it ends the login, which takes everything with it.
- A credential that was made just before the api died, and not yet written down, ends by itself.
- Connections of one person (instead of the organization or a project), private networks and AWS IAM Identity Center are not a part of this yet.
