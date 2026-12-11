# Trust boundaries

The server protects a local vault from unauthorized network requests and accidental writes. It does not protect against an administrator or a compromised machine that can read its files.

| Boundary | Enforcement | Remaining trust |
|---|---|---|
| Network → API | HTTPS through the origin, OAuth signatures, audience, client allowlist and scopes | A stolen writable token can exercise its scope |
| Network → liveness | `/healthz` and OAuth metadata are the only unauthenticated routes; they return fixed status and public metadata only | Anyone can learn whether the server and vault are up |
| Browser → confirmation page | Optional `/approve/` routes: fresh owner OIDC sign-in (PKCE, nonce, state cookie, `auth_time` within five minutes), single-use same-origin form token, strict CSP, no note content beyond the affected paths | Keycloak and the owner's browser are trusted; anyone holding a link can only start a sign-in |
| Model → files | Hard YAML policy, path checks, size limits, revision checks | Note content is untrusted and may contain prompt injection |
| Chat → grants | Hashed actor/chat, configuration fingerprint, expiry, SQLite state | Host must supply authentic chat identity |
| User approval → operation | Exact operation binding, single execution claim, audit events | Create/edit approval is host/model-reported, not cryptographically signed human consent |
| Owner → delete or rename | The model cannot approve; only an elicitation answer, the signed-in confirmation page, or the server terminal can confirm, for one operation within the approval TTL | An elicitation answer comes from the app; use the page or terminal if the app is not trusted |
| Files → recovery | Journal, checksummed trash, reconciliation and separate backups | Filesystem and SQLite cannot commit atomically; Sync is another writer |
| npm → running service | Exact version install, staging checks, manual rollout and rollback | Registry, release pipeline, dependencies and administrators are trusted |

Folder grants never permit deletion or renaming. Read-only OAuth scopes cannot write. Configuration belongs outside the vault so note edits cannot expand policy. Never expose SQLite, journals, backups, Sync credentials or the Docker socket through the public server.

A configuration change alters the permission fingerprint. Returning to an older configuration can make its unexpired grants applicable again; revoke unwanted grants explicitly. An image rollback does not roll back user notes or automatically restore authentication state. Device delivery and end-to-end human approval require separate acceptance tests.
