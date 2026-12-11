# Support and verification

Each deployment serves one owner's vault. The same code can run in separate
deployments for different owners.

| Surface                          | Evidence                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| HTTPS with OAuth                 | Synthetic TLS server and issuer keys exercise discovery, auth refusal, token scopes and vault reads/writes |
| Local stdio                      | Tests exercise discovery, reads, writes and approval isolation over real process pipes                     |
| npm package                      | A clean tarball installation initializes and reads a disposable note                                       |
| Hosted clients and Obsidian Sync | Verify signed-in client linking and device delivery in the target deployment                               |

For a regression, include the server version, Node version, transport, sanitized
error and a disposable reproduction. Keep tokens, notes and databases private.
