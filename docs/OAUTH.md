# Connect a remote MCP client

Use one production Keycloak instance and create a distinct confidential or
public OAuth client registration per app, as required by the app. Register
only its exact redirect URIs and use authorization code with PKCE (S256).
Keep the management console private. Use production mode, a supported
external database and an external backup of the issuer. [Keycloak production guide](https://www.keycloak.org/server/configuration-production)
[OAuth security best practices](https://www.rfc-editor.org/rfc/rfc9700.html)

## Configure the vault service

| Variable | Value |
| --- | --- |
| `OAUTH_ISSUER` | Exact HTTPS issuer from Keycloak discovery |
| `OAUTH_JWKS_URL` | HTTPS `jwks_uri` from the same issuer |
| `OAUTH_RESOURCE` | Exact public MCP URL, for example `https://mcp.example.com/obsidian` |
| `OAUTH_OWNER_SUBJECT` | Stable Keycloak `sub` of the authorized owner |
| `OAUTH_CLIENT_IDS` | Comma-separated registered client IDs allowed on this vault |
| `TLS_CERT_FILE` | PEM certificate and intermediate chain |
| `TLS_KEY_FILE` | PEM private key, readable by the service account |

Keycloak must issue a signed JWT access token with the exact public URL in its
audience, the owner's subject, and the registered client in `azp` or
`client_id`. Give clients `obsidian.read` by default and grant
`obsidian.write` only as needed. Prefer short-lived access tokens and grant
`offline_access` only when a named app needs persistent sign-in. Disabling a
client blocks new tokens. Already-issued JWTs are checked locally until expiry.
Remove its ID from the allowlist and restart for immediate server-side cutoff.

Set variables through your service manager or the ignored Compose `.env`.
Compose reads the TLS pair from `secrets/tls/`. Use an automated certificate
renewal workflow and restart the service after replacing the certificate pair.
Keep certificate verification on for every HTTPS hop. If a private CA signs
the origin certificate, install that CA on the reverse proxy and keep the
public endpoint on a publicly trusted certificate.

## Configure the edge and verify

Route the public MCP path to the backend `/mcp`. Forward the matching
`/.well-known/oauth-protected-resource/obsidian` path as-is. Preserve
`Authorization`, `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` and
`WWW-Authenticate`. Avoid caching these routes. Limit request rates and log
metadata such as response status and latency, omitting tokens and note bodies.
Block public access to the origin listener. Browser requests with an
`Origin` header must match the public MCP origin.

1. On staging, verify the certificate chain, protected-resource discovery, and
   the unauthenticated `401` challenge. Plain HTTP must never serve MCP or accept credentials.
2. Link every required app and confirm modern discovery and a disposable note
   read. Verify the intended read-only or write scope from each account.
3. Preserve backups and record the running version, approved client IDs,
   TLS renewal owner and rollback contact. Perform the cutover manually.
   The previous URL-and-token ChatGPT Sites gateway cannot connect.
4. Rotate any former trial credentials that appeared in chat or logs. Remove
   retired registrations and routes only after you verify active clients.

See the [MCP authorization requirements](https://modelcontextprotocol.io/docs/specification/2026-07-28/basic/authorization/)
and [security policy](../SECURITY.md).
