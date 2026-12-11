# Obsidian MCP

Give MCP clients scoped access to your own Obsidian vault. YAML defines which
notes each deployment can read or edit. New configurations are read-only.

| Use | Connection |
| --- | --- |
| Same computer as the vault | Local stdio over an OS process pipe |
| Remote app or server | Streamable HTTP over TLS with OAuth |

HTTPS requires MCP `2026-07-28` with `server/discover`. Local stdio also
accepts the older `2025-11-25` handshake that desktop apps such as Cursor
still use. The previous
URL-and-token ChatGPT Sites app must be replaced with a native OAuth connector
that supports this revision.

## Get started

Use Node.js 24 or newer. Install a release that includes these changes, or run
`npm ci && npm run build` and substitute `node dist/cli.js` for the package
command below.

```sh
npx @ma7dev/obsidian-mcp init --vault /absolute/path/to/vault
npx @ma7dev/obsidian-mcp serve --transport stdio
```

- [Connect clients and run on a server](docs/SETUP.md)
- [Set up Keycloak and HTTPS](docs/OAUTH.md)
- [Security and reporting](SECURITY.md)
- [Contribute and run tests](CONTRIBUTING.md)
- [Optional agent setup skill](skills/obsidian-mcp-setup/SKILL.md)

See the [changelog](CHANGELOG.md), [upstream attribution](NOTICE.md) and
[MIT license](LICENSE). This independent project is unaffiliated with Obsidian
or OpenAI.

## Vault inspection and maintenance

| Tool | Purpose | Limits |
|---|---|---|
| `get_vault_stats_tool` | Count visible Markdown notes and bytes, list folders and ten largest notes | First 100 folder totals; metadata snapshot can change during scans |
| `get_backlinks_tool` | Find notes linking to a given `path` | 100 matches, 32 MiB read budget; skips oversized notes; includes frontmatter links; reference-style links are unsupported |
| `audit_inbox_names_tool` | Find filenames that do not match the configured capture template, including nested inbox folders | First 100 violations; ignores `_index.md` by default; pass `ignore_names: []` to include it |

These tools require authentication, accept OAuth read scope and never modify notes. They see only notes allowed by the server policy. Inspect `complete`, `skipped` and truncation fields before treating results as exhaustive. All vault listings stop at the `limits.max_notes` safety limit (100,000 by default). Naming audits use YAML settings, not a fixed folder or timezone.

| Tool | Behavior |
|---|---|
| `get_note_outline_tool` | Bounded heading outline with line numbers and revision-pinned pagination |
| `get_note_properties_tool` | Bounded frontmatter properties with revision-pinned pagination |
| `update_note_properties_tool` | Set/remove YAML properties, preserving body and comments; exact revision and normal edit permissions |
| `prepare_rename_note_tool` | Generate destination from YAML naming rules; preview all affected Markdown paths without editing notes |
| `apply_rename_note_tool` | Always needs the owner's own confirmation for the exact prepared multi-file change; see [owner confirmation](docs/APPROVALS.md#owner-confirmation-for-deletes-and-renames) |

Metadata uses selected MIT-licensed upstream modules; see [provenance](NOTICE.md). Metadata parsing rejects lines over 8,192 characters promptly; text search and ordinary reads still support those notes. Rename requires a complete scan of policy-visible Markdown (maximum 32 MiB, 100 changed files, 8 MiB plan) and fails if any required note cannot be parsed or written. It repairs supported Markdown/wikilinks and frontmatter links, including relative links in the moved note. It does **not** repair Canvas, Bases, reference-style Markdown or links outside the read scope. Preview that scope before approval. It is a recoverable sequence of writes, not an atomic cross-file transaction. External editors and Sync do not share the server lock.

Same-day package revisions use `YYYY.M.D-rev.N` and are published on npm `latest`. Always pin the full version for deployment. These are SemVer prerelease identifiers; use `latest` or the exact version rather than assuming a date-only version range selects them.
