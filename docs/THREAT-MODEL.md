# Trust boundaries

The server protects a local vault from unauthorized network requests and accidental writes. It does not protect against an administrator or a compromised machine that can read its files.

| Boundary | Enforcement | Remaining trust |
|---|---|---|
| Network → API | HTTPS through the origin, OAuth signatures, audience, client allowlist and scopes | A stolen writable token can exercise its scope |
| Network → liveness | `/healthz` and OAuth metadata are the only unauthenticated routes; they return fixed status and public metadata only | Anyone can learn whether the server and vault are up |
| Model → files | Hard YAML policy, path checks, size limits, revision checks | Note content is untrusted and may contain prompt injection |
| Chat → grants | Hashed actor/chat, configuration fingerprint, expiry, SQLite state | Host must supply authentic chat identity |
| User approval → operation | Exact operation binding, single execution claim, audit events | Approval is host/model-reported, not cryptographically signed human consent |
| Files → recovery | Journal, checksummed trash, reconciliation and separate backups | Filesystem and SQLite cannot commit atomically; Sync is another writer |
| npm → running service | Exact version install, staging checks, manual rollout and rollback | Registry, release pipeline, dependencies and administrators are trusted |

Folder grants never permit deletion. Read-only OAuth scopes cannot write. Configuration belongs outside the vault so note edits cannot expand policy. Never expose SQLite, journals, backups, Sync credentials or the Docker socket through the public server.

A configuration change alters the permission fingerprint. Returning to an older configuration can make its unexpired grants applicable again; revoke unwanted grants explicitly. An image rollback does not roll back user notes or automatically restore authentication state. Device delivery and end-to-end human approval require separate acceptance tests.
