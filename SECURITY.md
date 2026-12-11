# Security and data handling

Start with a read-only policy and grant apps the minimum OAuth scope they need.
Keep the vault, configuration, journal and TLS private key under separate
access controls.

| Boundary | Enforcement |
| --- | --- |
| Network → MCP | TLS 1.2 or 1.3, strict protocol revision, browser Origin validation, no credentialed plaintext endpoint |
| OAuth → vault | Verify the signature, issuer, audience, expiry, owner subject and approved client ID before dispatch |
| Tool → notes | Read/write scopes, YAML path policy, hidden path and symlink checks, and bounded request and note sizes |
| Updates → recovery | Revision checks, approval state and a local preimage journal |

Configuration, certificate keys and journals belong outside the vault.
Mount configuration and TLS material read-only. Review the client allowlist,
Keycloak scope mappings, certificate renewal and backup recovery before each
production change. Apply rate limits at the edge and alert on authentication
failure rates, service errors and certificate expiration. Keep tokens and note
content out of request logs.

A signed access token is usable by its holder until expiry or removal of the
client from the allowlist. Keep lifetimes short. Write access and host-reported
chat approvals trust the authorized app. Store only data you are willing to
share with that app and its provider. See [the threat model](docs/THREAT-MODEL.md)
and [the OAuth setup and migration guide](docs/OAUTH.md).

Report suspected vulnerabilities through a private GitHub security advisory if
available, or ask the maintainer for a private channel. Keep credentials,
private notes and operation logs out of public issues.
