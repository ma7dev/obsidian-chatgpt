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
