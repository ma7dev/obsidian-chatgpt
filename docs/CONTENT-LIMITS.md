# Predictable note sizes and reads

These are generic default limits, configurable through [server YAML](CONFIGURATION.md) within documented safety ceilings. The server measures UTF-8 bytes, not words or JavaScript string length. Arabic, emoji, frontmatter and Markdown formatting all count toward the same write limit.

| Operation                  | Limit and behavior                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------- |
| New or updated note        | 1,048,576 bytes (1 MiB); reject larger content without truncating or saving             |
| Read response content      | At most 16,384 bytes (16 KiB); never split a UTF-8 character                            |
| Continue reading           | Supply `next_offset` as `offset` and the first page's `revision` as `expected_revision` |
| Changed file between pages | Reject continuation; restart at offset zero                                             |
| Existing notes over 1 MiB  | Read in pages and search; whole-note mutation/recovery operations reject them           |
| Append or patch            | Uses the complete internal preimage; resulting note must fit 1 MiB                      |
| Exact search               | Up to 50 matching files, each with at most 256 bytes of excerpt                         |
| Exact scan budget          | 128 MiB per search; return `complete: false` and the reason when reached                |
| HTTP request envelope      | 6 MiB + 64 KiB, allowing JSON escaping of a 1 MiB note                                  |

The read cap applies to `content`, excluding JSON metadata. Every page includes the full-file SHA-256 revision, total byte size, returned bytes, `has_more`, and `next_offset`. The server streams the file to compute its revision with bounded memory; it does not claim each page costs only 16 KiB of disk reads. Empty notes return empty content and no continuation.

Read pages are not replacements for whole notes. Use revision-guarded patch/append tools for focused changes; do not replace a note with the first page. The approval preview retains complete before/after text for the user in UI-only metadata rather than sending whole-note copies into model-visible results.

Exact search scans beyond the former 256 KiB threshold and handles long lines without loading whole files. It escapes query syntax, scans paths in stable sorted order and reports unavailable or changed files. Search offsets are UTF-8 byte positions suitable for locating a match; subsequent reads must still use a current revision. This is the bounded literal-search implementation, not an FTS5 or semantic index.

The maintainer server and gateway were upgraded together on 2026-12-08. ChatGPT capture, read and search passed; boundary-size tests remain synthetic checks. Sync remains independent of search and response limits.

## Deterministic creation

Use `capture_note_tool` with `title`, `content` and a stable `request_id`. The generic default is `Inbox/YYYY-MM-DD HHmm Title.md` in UTC. YAML defines the default directory, timezone, filename template and alternate-directory template. An explicit `directory` is for a destination requested by the user. Collisions add ` (2)`, ` (3)`, and so on without overwriting. Titles normalize to NFC, collapse whitespace and reject unsafe characters or more than 180 UTF-8 bytes.

Identical retries with the same request ID return the original path, even after the minute changes. Changed payloads with the same ID fail. Capture receipts and the exclusive capture lock live in the private journal outside the vault. After a process crash, an operator must inspect any stale lock or unresolved receipt before clearing it; the server fails closed instead of making duplicate notes. Legacy `write_note_tool` creates are rejected with migration guidance; existing-note edits retain revision checks and configured approval behavior.
