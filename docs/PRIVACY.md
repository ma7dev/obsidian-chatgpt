# Privacy and data flow

With local stdio, the client invokes the server as your operating-system user.
A remote client signs in at your configured identity provider, then sends
OAuth access tokens and MCP requests over HTTPS.

The server keeps your vault and a local preimage journal. Your identity
provider holds account and client registrations. Note contents are shared
with the authorized AI client when it reads them. Its provider may retain
requests and responses according to your account settings and its policies.

The server writes one JSON line per request and per tool call to stderr. A line
holds the time, route, HTTP status, JSON-RPC method, tool name, outcome,
duration, token scope and the first 12 characters of hashed identities. It
never holds note content, note paths, search queries or error messages. Set
`AUDIT_LOG=off` to turn it off. Docker keeps these lines in its container log.

If you set `NTFY_URL`, the server sends your ntfy server a short alert when
a delete or rename waits for you. The alert names the kind of change and
links to the confirmation page. It never names notes or includes note text.
Without the page, it includes the operation ID for the terminal command.

If you turn on search by meaning, the server sends the text of every note
the read policy allows, and each search query, to the embeddings engine.
The managed engine and the Docker `embeddings` profile run on your own
machine, so note text stays there. An external `EMBEDDINGS_URL` sends it to
that server. Vectors stay in the private journal folder.

Disconnect an app using its account settings and the issuer's client or
session controls. To cut off already-issued tokens from a particular
registration, remove the client ID from the server allowlist and restart.
Disconnecting an app leaves your notes, backups and prior conversations in
their original locations.

Do not post credentials, private notes or account identifiers in public issues.
