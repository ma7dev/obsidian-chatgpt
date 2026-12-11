# Privacy and data flow

With local stdio, the client invokes the server as your operating-system user.
A remote client signs in at your configured identity provider, then sends
OAuth access tokens and MCP requests over HTTPS.

The server keeps your vault and a local preimage journal. Your identity
provider holds account and client registrations. Note contents are shared
with the authorized AI client when it reads them. Its provider may retain
requests and responses according to your account settings and its policies.

Disconnect an app using its account settings and the issuer's client or
session controls. To cut off already-issued tokens from a particular
registration, remove the client ID from the server allowlist and restart.
Disconnecting an app leaves your notes, backups and prior conversations in
their original locations.

Do not post credentials, private notes or account identifiers in public issues.
