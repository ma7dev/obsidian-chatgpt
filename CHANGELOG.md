# Changelog

## 2026.12.11-rev.10 — One vault, many OAuth agents

- Shared HTTP vaults map each OAuth `client_id` to its own inbox tag via `capture.agents`.
- ChatGPT and Gemini can share one vault without stamping each other's agent label.
- Local stdio connections still use `capture.agent` in their own config.

## 2026.12.11-rev.9 — HTTP behind a TLS proxy

- OAuth HTTP can run without TLS files when a reverse proxy or tunnel already terminates HTTPS. Set both `TLS_CERT_FILE` and `TLS_KEY_FILE` for direct HTTPS.
- Fixes a broken npm tarball for rev.8.

## 2026.12.11-rev.8 — Per-agent inbox tags

- New `capture.agent` setting and `{agent}` filename placeholder. Notes can look like `00 inbox/2026-12-11 2154 (chatgpt) Title.md`.
- A connection with an agent label can create in the capture directory and edit notes stamped with its own tag. It cannot edit another agent's tagged notes, even with a folder grant.
- Use with `write_access: policy` so the YAML and chat approvals decide writes, not the OAuth write scope alone.

## 2026.12.11-rev.7 — Antigravity plugin

- New Antigravity plugin in `antigravity/`. It runs this exact version through `npx` and reads `~/.config/obsidian-mcp/config.yaml`. Install it with `agy plugin install ./antigravity`.
- In the Antigravity App, the vault graph opens in the side panel and as a full page from **Plugins**.
- `show_graph_tool` no longer needs `path`. Without one, it starts from the note with the most backlinks.
- New policy setting `write_access: policy`. It lets the YAML write list and chat approvals decide writes, even when an app's sign-in only has `obsidian.read`. The default `token` keeps the old rule.
- New `features.semantic.copy_index_from` setting. A new index copies vectors from another index once, only for notes this policy can see and that haven't changed, so a second app doesn't embed the whole vault again.
- The graph view has a search box. Type a note name and pick a match to redraw the graph around it.
- The stdio server now stops when its input closes, even while it is embedding notes in the background. Before, a server started through `npx` could keep running after the app quit.

## 2026.12.11-rev.6 — Lighter word search

- Word search no longer holds a word list for every note at once. On a 1,900-note vault this cuts server memory after a few searches from about 430 MB to about 300 MB, with the same results.

## 2026.12.11-rev.5 — Switches for heavier features

- New `features` settings with `light`, `standard` and `full` presets, plus single switches for the scan cache, the tools that read the whole vault, the graph view and search by meaning. Tools that are off are hidden, so the AI does not see them. Changing these switches does not reset chat approvals.
- Search by meaning can run a managed llama.cpp engine: it starts on the first search, listens on `127.0.0.1` only with a new key each time, runs at low priority with a thread cap and stops when idle. Or keep using your own engine with `EMBEDDINGS_URL`.
- New notes are embedded in the background by default, one build per vault, and searches no longer wait to embed. `build` and `index_budget_seconds` change that.
- Docker: an optional `embeddings` profile runs llama.cpp in its own locked-down container. `EMBEDDINGS_URL` may now use plain HTTP to private network hosts and Docker service names.
- When search by meaning is on, a search now uses only notes already embedded unless `build: on_search` is set.

## 2026.12.11-rev.4 — Graph view, search by meaning and faster scans

- `show_graph_tool` shows the notes around one note as an interactive graph in apps that support MCP Apps (Claude, ChatGPT, VS Code). Click a note to open it in Obsidian or load its links. Other apps get the same data as text.
- Optional search by meaning through any OpenAI-compatible embeddings server, such as local Ollama (`EMBEDDINGS_URL`, `EMBEDDINGS_MODEL`). `find_notes_tool` gains `mode` (keyword, semantic or hybrid), and `find_similar_notes_tool` is new. It is off unless you set it up. When on, note text the policy allows goes to that server.
- `obsidian-mcp embeddings build` embeds the whole vault up front.
- The note scan is cached between calls and only rereads notes that changed. The cache is kept apart per vault and policy.

## 2026.12.11-rev.3 — Graph, tags, ranked search and Obsidian file types

- Graph: outgoing links, unresolved links, orphans, dead ends, local neighborhoods and the shortest link path between two notes.
- Retrieval: ranked search with snippets, heading paths and folder, tag and property filters. Also tags, name and alias lookup, heading and block reads, daily notes and tasks.
- Writing: insert under a heading, tick tasks, create notes from templates, and `format_warnings` on every create and edit. Plus a format check tool and a short Obsidian Markdown guide.
- Obsidian files: read Canvas files and run Bases views with a safe filter subset that fails closed. `list_notes_tool` gains `kind`.
- Note results include `obsidian://open` links. The new optional `obsidian` settings section sets the vault name and daily-note and template folders.
- Every new tool follows the read policy. Notes hidden by policy never appear, even when a visible note links to them.

## 2026.12.11-rev.2 — Cursor works again over stdio

- Fix: local stdio accepts the `2025-11-25` handshake again. Today's earlier releases refused it, so Cursor could not connect. HTTPS still requires `2026-07-28`.
- Apps on the older handshake (such as Cursor) now get the in-app confirmation form for deletes and renames. Checked live in Cursor.
- An in-app "no" now leaves the operation pending instead of rejecting it for good, because Cursor sends "decline" when its own timer ends. Reject for good with the page, `operations approve --reject`, or `approve_operation_tool`.
- The server stops waiting for an in-app answer after 100 seconds, before Cursor's two-minute tool timeout, and returns the fallback.

## 2026.12.11-rev.1 — Confirmation options and tunnel paths

- Add `owner_confirmation_form: false` to the policy to stop apps from confirming deletes and renames with an in-app form.
- Optionally send an ntfy push (`NTFY_URL`, `NTFY_TOKEN_FILE`) when a delete or rename waits for the owner. It never names notes.
- Serve MCP and the confirmation page on their public paths too, so a Cloudflare Tunnel can forward them without rewriting. Document the tunnel route.

## 2026.12.11 — OAuth-only HTTPS and owner-confirmed deletes

- `list_notes_tool` returns pages of up to 1,000 paths (200 by default) with a `next_cursor`, and can narrow to one folder.
- The listing cap is now `limits.max_notes` (default 100,000, was a fixed 10,000), so search, backlinks and stats work on large vaults. The new setting changes the configuration fingerprint, so existing chat grants need approval again once.
- Add unauthenticated `GET /healthz` and a Docker health check.
- Log one JSON line per HTTPS request and tool call to stderr, with no note content, paths or error text. `AUDIT_LOG=off` disables it.
- Accept `scp` scope claims and IPv6 listen hosts.
- Deletes and renames now need the owner's own confirmation. A model can no longer approve them with `approve_operation_tool`; it can only reject them. Owners confirm through an MCP form in apps that support it, an optional signed-in confirmation page (`OAUTH_APPROVAL_CLIENT_ID`, `OAUTH_APPROVAL_CLIENT_SECRET_FILE`; fresh Keycloak sign-in under five minutes old), or `obsidian-mcp operations approve --id`. Hosts that auto-approved deletes must now ask the owner.
- The npm auto-updater now updates HTTPS/OAuth deployments. Its in-container probe checks liveness and OAuth enforcement without credentials, and a failed probe rolls back.

- Require MCP `2026-07-28` for HTTP and stdio. Retire the legacy Sites gateway and local token commands.
- Require TLS and OAuth on every network listener, with an explicit OAuth client allowlist.
- Let expired approvals and writes refused before any change (held lock, revision conflict, existing note) be requested again with a fresh approval, instead of blocking that operation for good.
- Explain a held `write.lock` or `capture.lock` and point to `locks clear`, instead of a raw `EEXIST` error.
- Require a manual deployment cutover from earlier releases. The deployment compatibility marker advances to 2; vault policy and permission journal formats stay the same.

## 2026.12.10-rev.2 — Optional OAuth resource support

- Add optional OAuth resource discovery and JWT access token verification for HTTP MCP clients. Existing access tokens remain supported.

## 2026.12.10-rev.1 — Upstream-backed vault tools

- Reuse MIT-licensed Connector metadata, link resolution, rewriting and frontmatter logic, with pinned provenance.
- Add bounded outlines and properties, guarded property updates, and explicitly approved rename plans with revision checks and recovery records.
- Reject pathological metadata lines promptly; ordinary read/search still support long lines.
- Same-day releases use `YYYY.M.D-rev.N` on npm `latest`; existing immutable versions remain unchanged.

- Add read-only vault statistics, bounded backlinks and configurable inbox filename auditing to MCP and gateway discovery. All three respect read policies and read-only tokens; scans report partial coverage.

## 2026.12.10 — Inbox subtree naming

- Document public self-hosting app onboarding, per-user URL/token isolation, verification limits and troubleshooting.

- Add a portable agent setup skill and include it in npm package contents.

- Rename the public repository to `ma7dev/obsidian-mcp`; update source, plugin and publishing references. The npm package remains `@ma7dev/obsidian-mcp`.

Versions use `YYYY.M.D`, without leading zeros. Preview releases append `-beta.N`. See [release conventions](CONTRIBUTING.md#release-versions). Entries describe source changes; deployment and npm publication are separate steps.

## 2026.12.8-beta.5 — 2026-12-08

- Add CLI stdio transport using the same external YAML as HTTP.
- Accept provider-neutral per-conversation metadata on HTTP and stdio while preserving existing ChatGPT identities.
- Add opt-in exact-operation approval for clients without conversation metadata; never create reusable grants in that mode.
- Document desktop/CLI configurations and distinguish protocol tests from hosted web/mobile compatibility.

## 2026.12.8-beta.4 — 2026-12-08

- Add local CLI commands to validate configuration, explain/revoke chat grants, inspect operations, reconcile verified outcomes and restore deleted notes without overwrite.
- Add read-only health reporting with optional stale-aware Sync observations; device delivery remains unverified.
- Reject unsupported SQLite state schemas and ambiguous capture recovery.
- Add opt-in Linux npm updater with compatibility check, authenticated health probe, image rollback and failed-release quarantine.
- Prepare encrypted backup, isolated restore-test and retention-preview commands. No backup schedule or cleanup is enabled.
- Add a 72-case permission matrix, recovery regression tests, packaged-install CI, operator guide, support matrix and threat model.

## 2026.12.8-beta.3 — 2026-12-08

- Add authenticated, read-only `get_version_tool` through the server and ChatGPT gateway. Reports the installed server package version, including with read-only tokens and no chat identity.
- Derive server handshake and version-tool output from the installed package manifest to prevent version drift.

## 2026.12.8-beta.2 — 2026-12-08

- Add SQLite chat-specific note/folder grants, pending approvals, single-claim operations, receipts and audit events.
- Require separate explicit host-reported approval for each deletion; remove unrestricted host approval mode.
- Add YAML automatic-create folders and expiry defaults, plus CLI inbox/timezone/automatic-create options.
- Forward host chat metadata scoped by authenticated gateway user; fail closed for missing chat identity.
- Remove the custom ChatGPT review panel. Document host-reported consent and filesystem/SQLite recovery limits.
- Preserve legacy server proposal mode for existing configurations; require explicit migration for the new gateway.

- Fix MCP 2026-07-28 gateway responses: required result type, cache hints and server identity, while retaining legacy response compatibility.

- Use the `latest` npm dist-tag for releases and unqualified `npx` commands in setup instructions.

- Retry registry verification after publishing while npm processes the package.

## 2026.12.8-beta.1 — 2026-12-08

### Added

- Tag-triggered npm CD with version checks, tests, provenance, beta/stable dist-tags, and trusted-publishing support.

- Installable `@ma7dev/obsidian-mcp` CLI with vault initialization, server startup, and token creation, listing and revocation.
- One YAML configuration for vault paths, permissions, inbox naming, timezone and content limits, with generic defaults.
- Deterministic capture filenames, collision handling and request deduplication.
- Paginated, UTF-8-safe reads and bounded literal search with snippets and explicit incomplete-result warnings. Default limits: 1 MiB per new or updated note and 16 KiB per read page.
- Revision-bound edit and deletion proposals, an embedded approval card, and recovery storage.
- Synthetic integration tests and an npm tarball/npx smoke check.

### Changed

- Switched release versions from semantic numbering to calendar dates.
- Simplified setup to a server URL and revocable token; included this changelog in the npm package.
- Kept the ChatGPT gateway while separating owner-specific settings from reusable code.
- Simplified Compose deployment and documented optional HTTPS transport and Obsidian Sync.

### Fixed

- Empty ChatGPT note-read results by returning structured data alongside text results.
- BOM preservation in reads and revision hashes, bounded write preimages, strict Bearer parsing, malformed request handling and token revocation checks after body reads.

### Removed — migration required

- Username/password portal, browser setup wizard, legacy OAuth/Cloudflare Access and signed-gateway authentication paths, and static-key authentication.
- Unused schema-generation dependencies and legacy Compose overlays.

Existing installations must back up vault, journal, token state and configuration before migration. Preserve the authentication database to retain existing tokens. Legacy authentication installations must migrate to URL + token setup; see [setup instructions](docs/SETUP.md).

### Verification and known issues

- Production ChatGPT connection, capture, read-back and search checks passed after the coordinated server/gateway update.
- The embedded approval card still displays “Couldn’t open app”. Pending edits remain unapplied; do not bypass approval as a workaround.
- Cross-device Sync delivery and Android behavior remain unverified.
- Published through GitHub Actions with provenance. Registry version and integrity verified after npm processing completed; the original workflow’s immediate verification step failed before availability. Production deployment identifiers are separate from package versions.

- Gateway accepts portable HTTPS service paths; changing paths clears the destination-bound token.

## 2026.12.10-rev.1 — Upstream-backed vault tools

- Reuse MIT-licensed Connector metadata, link resolution, rewriting and frontmatter logic, with pinned provenance.
- Add bounded outlines and properties, guarded property updates, and explicitly approved rename plans with revision checks and recovery records.
- Reject pathological metadata lines promptly; ordinary read/search still support long lines.
- Same-day releases use `YYYY.M.D-rev.N` on npm `latest`; existing immutable versions remain unchanged.

- Apply the configured inbox filename template to every nested capture directory, without matching sibling directories or hardcoding a vault layout.
