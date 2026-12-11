# Server configuration

Each owner chooses their own folders, timezone and capture format. The public code does not depend on any particular vault layout.

For CLI use, edit the `settings` and `policy` sections in the single generated `config.yaml`. The `server` section selects the vault, state directory, host and port; relative filesystem paths resolve from the config directory. The HTTPS server reads `policy` and `settings` again on every request, so those changes apply to the next request. Changes to the `server` section or OAuth environment need a restart, and so does a stdio session. For advanced direct HTTP/stdio setup, copy `config/settings.example.yaml` to a private file **outside the vault**, edit it and set `SETTINGS_PATH` to its absolute path in the server environment. For Docker, mount the file read-only and use its container path. Restart the service after changes. Do not commit your personal file; `config/settings.yaml` is ignored.

```yaml
version: 1
capture:
  directory: Inbox
  timezone: UTC
  filename: '{date} {time} {title}.md'
  alternate_filename: '{title}.md'
limits:
  note_bytes: 1048576
  read_page_bytes: 16384
```

| Setting | Meaning |
|---|---|
| `capture.directory` | Default vault-relative capture directory |
| `capture.timezone` | IANA timezone used for the server clock |
| `capture.filename` | Filename template in the default directory and all its subfolders |
| `capture.alternate_filename` | Filename template for explicitly requested directories outside the default directory tree |
| `{date}`, `{time}`, `{title}` | Gregorian YYYY-MM-DD, 24-hour HHmm, normalized title; timestamps come from the server |
| `limits.note_bytes` | Maximum UTF-8 bytes for new and updated notes, 1–1,048,576 |
| `limits.read_page_bytes` | Maximum UTF-8 content per read, 4–16,384 |
| `limits.max_notes` | Most notes one listing, search, stats or backlink scan may walk, 1–1,000,000; default 100,000 |
| `obsidian.vault_name` | Vault name used in `obsidian://open` links; default is the vault folder name |
| `obsidian.daily_notes.folder`, `.format` | Daily-note folder and Moment-style date format (`YYYY`, `MM`, `DD`, `ddd`, `MMMM`, `[text]` and similar). Default: the vault's `.obsidian/daily-notes.json`, then `YYYY-MM-DD` in the vault root |
| `obsidian.templates_folder` | Folder for `list_templates_tool`. Default: the vault's `.obsidian/templates.json` |

The `obsidian` section is optional. If you leave it out, the server reads only the `folder` and `format` fields of those two small Obsidian settings files. It never reads other `.obsidian` files. Daily-note and template folders still need read access in the policy.

The upper bounds are protocol safety ceilings, independent of an owner's preferences. HTTP envelope limits still allow JSON escaping at the maximum supported size. Size settings may be lowered without recompiling the service. Character boundaries, revisions, no-overwrite creation and path safety remain enforced in code.

Without `SETTINGS_PATH`, the generic defaults shown above apply. Unknown keys, invalid timezone names, unsafe paths/templates and out-of-range limits fail validation. Configuration must remain outside the vault so a note edit cannot change server behavior.

Permissions are separate: set `POLICY_PATH` to your private permission YAML, based on `config/policy.example.yaml`. The default and example policy are read-only; explicitly choose writable folders. `deny`, `deny_write_names` and `approve_existing` control restrictions and existing-note approval behavior. Capture destination settings never grant permission to write there.

The service applies its own YAML settings to all connected apps. Service credentials and filesystem mount paths remain deployment environment settings, not public source values.

## Chat permission configuration

See [approval rules](APPROVALS.md) for the full trust boundary and migration.

| Policy key | Default | Meaning |
|---|---|---|
| `missing_chat_approval` | `deny` | Set `operation` for exact-operation approvals without conversation grants |
| `approval_mode` | `server` for old YAML; `chat` from new init | Legacy proposals or SQLite chat grants |
| `auto_create_directories` | `[]` | Automatic creation only; never bypasses `write`/`deny` |
| `grant_ttl_hours` | 24 | Chat grant lifetime, 1–168 hours |
| `approval_ttl_minutes` | 15 | Pending operation lifetime, 1–60 minutes |
| `owner_confirmation_form` | `true` | Set `false` to stop apps from confirming deletes and renames with an in-app form; the owner then uses the confirmation page or terminal |

In chat mode `approve_existing` is a legacy field; the chat rules always control edits/deletion. Configuration is owner-controlled, outside the vault. SQLite state is stored in `journal/permissions.sqlite`; include WAL/SHM safely in consistent backups.

## Server fields and validation

Run `npx @ma7dev/obsidian-mcp config validate --config /path/config.yaml` before restarting.

| `server` field | Default / requirement |
|---|---|
| `vault` | Required filesystem path to an existing vault |
| `state` | Required private state path outside the vault |
| `host` | `127.0.0.1`; explicitly choose `0.0.0.0` for container networking. IPv6 `::1` and `::` are also accepted |
| `port` | 18741; integer 1–65535 |
| `sync_status_file` | Optional external monitor JSON; see [operations](OPERATIONS.md) |

Relative filesystem paths resolve from the configuration directory. Unknown server fields are rejected. Keep TLS keys and OAuth client credentials outside the YAML and vault. [Policy example](../config/policy.example.yaml) enumerates hard read/write scopes, denials, legacy approval flag and chat defaults.

## Search by meaning (optional)

Search by meaning finds notes about the same idea even when they use other words. It is off by default. To turn it on, set these in the server environment and restart:

| Variable | Meaning |
|---|---|
| `EMBEDDINGS_URL` | An OpenAI-compatible `/embeddings` address, such as local Ollama at `http://127.0.0.1:11434/v1/embeddings`. Must use HTTPS unless it is on this machine. No user name or password in the URL |
| `EMBEDDINGS_MODEL` | Model name, such as `nomic-embed-text` |
| `EMBEDDINGS_API_KEY_FILE` | Optional file holding a key, sent as a `Bearer` token |

When it is on, `find_notes_tool` blends word and meaning results (`mode: hybrid`) by default. You can ask for `mode: keyword` or `mode: semantic`. `find_similar_notes_tool` lists notes close in meaning to one note. If the embeddings server fails, hybrid search returns word results with a `semantic_error` note.

The server stores note vectors in `embeddings.sqlite` in the journal folder. It only embeds notes the read policy allows. It re-embeds a note only when the note changes, and drops notes that are deleted or hidden. A search embeds new or changed notes for up to 10 seconds, then answers; `semantic_index.pending` shows how many are left. To embed a large vault up front, run `obsidian-mcp embeddings build --config /path/config.yaml` with the same `EMBEDDINGS_` variables. Setups without `config.yaml` build the index a little at a time during searches. Changing the model re-embeds every note.
