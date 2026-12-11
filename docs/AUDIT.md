# Local audit and simplification

This is a source review and synthetic test record, not an independent security certification or production verification.

| Area           | Result                                                                                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup          | One CLI-generated YAML file; generic folders/timezone; local token issue/list/revoke                                                                            |
| Authentication | Removed portal, password/session setup, OAuth/Access, signed-gateway and static-key paths; retained revocable token hashes and scope checks                     |
| Deployment     | One Compose configuration; optional tunnel and Sync profiles; localhost exposure by default                                                                     |
| Tool safety    | No overwrite on capture; revision checks; approval proposals for configured edits and all deletes; recovery journal                                             |
| Correctness    | Fixed BOM-preserving reads/revisions, bounded write preimage checks, strict Bearer parsing, malformed JSON-RPC handling, and revocation recheck after body read |
| Tooling        | Removed unused schema-generation dependencies; retained SQL migration history; added gateway type checking and clean builds                                     |
| Packaging      | npm allowlist includes compiled server, public examples/docs/license; private configuration and runtime state are excluded                                      |

## Remaining limits

- ChatGPT approval cards and Android/phone Sync need live end-to-end verification. A local UI harness is not a platform acceptance test.
- Gateway deployment requires trusted authenticated Sites dispatch and platform-specific setup; the npm package runs the vault server, not that gateway.
- DNS checks are separate from connection establishment. Gateway hosting must block private-network egress; DNS validation alone is not rebinding protection.
- Revision checks cannot make filesystem changes atomic with independent external Sync writers. Journals and backups remain necessary.
- Crashed write/capture locks and uncertain receipts require operator review. No automatic recovery, token rotation or journal cleanup is promised.
- Literal search is bounded, not a semantic or FTS index. Listings stop at `limits.max_notes` (100,000 by default); `list_notes_tool` pages results and can narrow to one folder. Large reads hash the entire file per page.
- HTTPS, service supervision, synchronization and backups are external operator responsibilities. No paid infrastructure was changed or provisioned.

The npm name lookup returned no publicly accessible package; scope ownership and publication authorization remain unverified. Nothing has been published or deployed by this audit.

## ChatGPT browser check — 2026-12-08

The installed production app's read-only connection test succeeded, but ChatGPT reported `{}` for the known synthetic approval-test note. A direct authenticated request to the backend returned the expected synthetic content and revision. The temporary diagnostic token was revoked immediately afterward. No note was changed.

The installed app did not expose `capture_note_tool` or read pagination arguments, so it is not running the new npm version. The backend-to-ChatGPT response path remains a live failure, not a passing end-to-end test. A local compatibility change now adds explicit structured JSON alongside text results, with a regression test; this is a candidate fix and has not been verified in ChatGPT. A separate test app or coordinated production update is needed to verify it. Local DNS/dispatch simulation does not establish real hosted routing or UI behavior.

## Production update and retest — 2026-12-08

The user authorized upgrading the existing server and gateway. The prior server image, Compose override and authentication database were retained for rollback; token state and permission policy were preserved. Gateway version 10 was published successfully.

The actual ChatGPT browser retest passed authentication, structured note reads, new tool-schema discovery, default-directory capture, configured timestamp naming, read-back and literal search. The previous empty-read response was resolved after the coordinated update. After the user accepted ChatGPT’s native Allow once prompt, the embedded review card displayed “Couldn’t open app”. A fresh resource URI with the current MCP Apps MIME type reproduced the failure. Production resource requests returned HTTP 200 with no Worker errors, but no widget iframe appeared in the browser. This does not establish that the resource response was accepted by ChatGPT. Applying an approved edit remains blocked on this UI failure. No existing note was changed by these checks. Device Sync receipt was not verified.

The npm package remains unpublished and the public GitHub branch still needs the reviewed source update.

Gateway version 11 contains the current MCP Apps resource MIME type. A subsequent server-side read confirmed the synthetic note remained unchanged. The configured widget origin is present. Do not bypass the approval requirement to work around the card failure; the exact cause has not been established.

## Chat permissions implementation — 2026-12-08 (local only)

The local candidate replaces the unrestricted host-mode patch with SQLite chat permissions. Tests cover grant persistence/isolation/expiry, configuration invalidation, exact approval/rejection, one-time deletion, concurrency, replay and uncertain-operation blocking. The gateway integration test uses a real local HTTP server with synthetic DNS/dispatch and host session metadata; it does not establish live ChatGPT support. Earlier publication/deployment status entries above are historical, not current release evidence. Production remains unchanged by this implementation.

## Release and live acceptance — 2026-12-08

Release `2026.12.8-beta.2` passed 34 local tests and the packed npm/npx smoke test. The public source/tag was pushed; the server image was upgraded with rollback configuration and token-state backup retained. The Sites gateway version 13 deployed successfully. The server was healthy and unauthenticated MCP requests returned 401.

Actual ChatGPT web calls passed connection, default-inbox capture, read, same-chat edit without server approval, and read-back of the changed revision. A read-only SQLite inspection independently confirmed two completed operations with nonempty hashed chat identities and one persisted note grant. Cross-chat edit and deletion-gate tests reached ChatGPT-native Allow once prompts and are waiting for the owner; those server-level live assertions have not yet run. No real user note was modified, and no note was deleted. Android and cross-device Sync were not verified.
