# Obsidian MCP

Give MCP clients scoped access to your own Obsidian vault. YAML defines which
notes each deployment can read or edit. New configurations are read-only.

| Use                        | Connection                          |
| -------------------------- | ----------------------------------- |
| Same computer as the vault | Local stdio over an OS process pipe |
| Remote app or server       | Streamable HTTP over TLS with OAuth |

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
- [Antigravity plugin](antigravity/README.md)

See the [changelog](CHANGELOG.md), [upstream attribution](NOTICE.md) and
[MIT license](LICENSE). This independent project is unaffiliated with Obsidian
or OpenAI.

## Vault inspection and maintenance

| Tool                     | Purpose                                                                                          | Limits                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `get_vault_stats_tool`   | Count visible Markdown notes and bytes, list folders and ten largest notes                       | First 100 folder totals; metadata snapshot can change during scans                                                        |
| `get_backlinks_tool`     | Find notes linking to a given `path`                                                             | 100 matches, 32 MiB read budget; skips oversized notes; includes frontmatter links; reference-style links are unsupported |
| `audit_inbox_names_tool` | Find filenames that do not match the configured capture template, including nested inbox folders | First 100 violations; ignores `_index.md` by default; pass `ignore_names: []` to include it                               |

These tools require authentication, accept OAuth read scope and never modify notes. They see only notes allowed by the server policy. Inspect `complete`, `skipped` and truncation fields before treating results as exhaustive. All vault listings stop at the `limits.max_notes` safety limit (100,000 by default). Naming audits use YAML settings, not a fixed folder or timezone.

| Tool                          | Behavior                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_note_outline_tool`       | Bounded heading outline with line numbers and revision-pinned pagination                                                                                                   |
| `get_note_properties_tool`    | Bounded frontmatter properties with revision-pinned pagination                                                                                                             |
| `update_note_properties_tool` | Set/remove YAML properties, preserving body and comments; exact revision and normal edit permissions                                                                       |
| `prepare_rename_note_tool`    | Generate destination from YAML naming rules; preview all affected Markdown paths without editing notes                                                                     |
| `apply_rename_note_tool`      | Always needs the owner's own confirmation for the exact prepared multi-file change; see [owner confirmation](docs/APPROVALS.md#owner-confirmation-for-deletes-and-renames) |

## Obsidian features

These tools understand links, tags, headings and Obsidian file types. They read every note the policy allows (up to a 32 MiB scan) and never show notes the policy hides. A link to a hidden note counts as unresolved. Results include an `obsidian://` link (`url`) that opens the note in the app.

| Tool                         | What it does                                                                                                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `find_notes_tool`            | Ranked search with snippets and the heading of each match. Filter by folder, tag and property. With no query, lists recent notes. Can also search by meaning when that is turned on                                                                                            |
| `read_note_section_tool`     | Read one heading section (`Parent#Child` for nested ones) or one `^block`                                                                                                                                                                                                      |
| `resolve_note_tool`          | Turn a name, `[[wikilink]]` or alias into a path                                                                                                                                                                                                                               |
| `list_tags_tool`             | Every tag with counts, or the notes with one tag (nested tags included)                                                                                                                                                                                                        |
| `get_outgoing_links_tool`    | Notes one note links to, plus unresolved names and attachments                                                                                                                                                                                                                 |
| `find_link_issues_tool`      | Unresolved links, orphans (nothing links in) or dead ends (nothing links out)                                                                                                                                                                                                  |
| `get_note_neighborhood_tool` | Notes within 1–3 link hops, with the links between them                                                                                                                                                                                                                        |
| `find_link_path_tool`        | Shortest chain of links between two notes                                                                                                                                                                                                                                      |
| `show_graph_tool`            | Interactive graph of the notes around one note, or around the most-linked note when no `path` is given. Claude, ChatGPT, Cursor and other apps with MCP Apps show it as a view you can click. The Antigravity App opens it in the side panel. Others get the same data as text |
| `find_similar_notes_tool`    | Notes close in meaning to one note (needs [search by meaning](docs/CONFIGURATION.md#search-by-meaning))                                                                                                                                                                        |
| `list_tasks_tool`            | Open or done `- [ ]` tasks with line numbers                                                                                                                                                                                                                                   |
| `get_daily_note_tool`        | Path and status of the daily note for a date                                                                                                                                                                                                                                   |
| `list_templates_tool`        | Notes in the templates folder; pass one as `template` to `capture_note_tool`                                                                                                                                                                                                   |
| `read_canvas_tool`           | Cards and connections of a `.canvas` file                                                                                                                                                                                                                                      |
| `query_base_tool`            | Rows of one view of a `.base` file. Unsupported filters fail instead of showing more notes; formulas are not run                                                                                                                                                               |
| `check_note_format_tool`     | Find broken properties, unknown callouts, bad block IDs, unclosed code blocks and unresolved links                                                                                                                                                                             |
| `get_markdown_guide_tool`    | Short guide to Obsidian Markdown for the model                                                                                                                                                                                                                                 |
| `insert_under_heading_tool`  | Add text at the start or end of one heading's section                                                                                                                                                                                                                          |
| `set_task_status_tool`       | Tick or untick one task by line                                                                                                                                                                                                                                                |

Use the `features` settings to turn off tools that read the whole vault, the scan cache or search by meaning on small machines; the `light` preset turns all of them off (see [configuration](docs/CONFIGURATION.md#features-that-use-more-memory-or-cpu)). The last two are edits: they need the note's revision and follow the normal edit approval rules. Creates and edits also return `format_warnings` when the saved note has formatting problems. Warnings never block a write. `list_notes_tool` lists Canvas and Bases files with `kind: canvas` or `kind: base`. Daily-note and template folders come from the vault's Obsidian settings unless the server settings set them (see [configuration](docs/CONFIGURATION.md)). They still need read access in the policy.

Metadata uses selected MIT-licensed upstream modules; see [provenance](NOTICE.md). Metadata parsing rejects lines over 8,192 characters promptly; text search and ordinary reads still support those notes. Rename requires a complete scan of policy-visible Markdown (maximum 32 MiB, 100 changed files, 8 MiB plan) and fails if any required note cannot be parsed or written. It repairs supported Markdown/wikilinks and frontmatter links, including relative links in the moved note. It does **not** repair Canvas, Bases, reference-style Markdown or links outside the read scope. Preview that scope before approval. It is a recoverable sequence of writes, not an atomic cross-file transaction. External editors and Sync do not share the server lock.

Same-day package revisions use `YYYY.M.D-rev.N` and are published on npm `latest`. Always pin the full version for deployment. These are SemVer prerelease identifiers; use `latest` or the exact version rather than assuming a date-only version range selects them.
