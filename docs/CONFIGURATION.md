# Server configuration

Each owner chooses their own folders, timezone and capture format. The public code does not depend on any particular vault layout.

For CLI use, edit the `settings` and `policy` sections in the single generated `config.yaml`. The `server` section selects the vault, state directory, host and port; relative filesystem paths resolve from the config directory. The HTTPS server reads `policy` and `settings` again on every request, so those changes apply to the next request. Changes to the `server` section or OAuth environment need a restart, and so does a stdio session. For advanced direct HTTP/stdio setup, copy `config/settings.example.yaml` to a private file **outside the vault**, edit it and set `SETTINGS_PATH` to its absolute path in the server environment. For Docker, mount the file read-only and use its container path. Restart the service after changes. Do not commit your personal file; `config/settings.yaml` is ignored.

```yaml
version: 1
capture:
  directory: Inbox
  timezone: UTC
  filename: "{date} {time} {title}.md"
  alternate_filename: "{title}.md"
limits:
  note_bytes: 1048576
  read_page_bytes: 16384
```

| Setting                                  | Meaning                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `capture.directory`                      | Default vault-relative capture directory                                                                                                                                                         |
| `capture.timezone`                       | IANA timezone used for the server clock                                                                                                                                                          |
| `capture.filename`                       | Filename template in the default directory and all its subfolders                                                                                                                                |
| `capture.alternate_filename`             | Filename template for explicitly requested directories outside the default directory tree                                                                                                        |
| `{date}`, `{time}`, `{title}`            | Gregorian YYYY-MM-DD, 24-hour HHmm, normalized title; timestamps come from the server                                                                                                            |
| `limits.note_bytes`                      | Maximum UTF-8 bytes for new and updated notes, 1–1,048,576                                                                                                                                       |
| `limits.read_page_bytes`                 | Maximum UTF-8 content per read, 4–16,384                                                                                                                                                         |
| `limits.max_notes`                       | Most notes one listing, search, stats or backlink scan may walk, 1–1,000,000; default 100,000                                                                                                    |
| `obsidian.vault_name`                    | Vault name used in `obsidian://open` links; default is the vault folder name                                                                                                                     |
| `obsidian.daily_notes.folder`, `.format` | Daily-note folder and Moment-style date format (`YYYY`, `MM`, `DD`, `ddd`, `MMMM`, `[text]` and similar). Default: the vault's `.obsidian/daily-notes.json`, then `YYYY-MM-DD` in the vault root |
| `obsidian.templates_folder`              | Folder for `list_templates_tool`. Default: the vault's `.obsidian/templates.json`                                                                                                                |

The `obsidian` section is optional. If you leave it out, the server reads only the `folder` and `format` fields of those two small Obsidian settings files. It never reads other `.obsidian` files. Daily-note and template folders still need read access in the policy.

The upper bounds are protocol safety ceilings, independent of an owner's preferences. HTTP envelope limits still allow JSON escaping at the maximum supported size. Size settings may be lowered without recompiling the service. Character boundaries, revisions, no-overwrite creation and path safety remain enforced in code.

Without `SETTINGS_PATH`, the generic defaults shown above apply. Unknown keys, invalid timezone names, unsafe paths/templates and out-of-range limits fail validation. Configuration must remain outside the vault so a note edit cannot change server behavior.

When several apps share one inbox, set `capture.agent` and put `{agent}` in the filename template so each note is tagged, for example `2026-12-11 2154 (chatgpt) Title.md`. That connection can edit its own tagged notes and cannot edit another agent's. See [approvals](APPROVALS.md#one-inbox-many-agents).

Permissions are separate: set `POLICY_PATH` to your private permission YAML, based on `config/policy.example.yaml`. The default and example policy are read-only; explicitly choose writable folders. `deny`, `deny_write_names` and `approve_existing` control restrictions and existing-note approval behavior. Capture destination settings never grant permission to write there.

The service applies its own YAML settings to all connected apps. Service credentials and filesystem mount paths remain deployment environment settings, not public source values.

## Chat permission configuration

See [approval rules](APPROVALS.md) for the full trust boundary and migration.

| Policy key                | Default                                     | Meaning                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `missing_chat_approval`   | `deny`                                      | Set `operation` for exact-operation approvals without conversation grants                                                                                                                        |
| `approval_mode`           | `server` for old YAML; `chat` from new init | Legacy proposals or SQLite chat grants                                                                                                                                                           |
| `auto_create_directories` | `[]`                                        | Automatic creation only; never bypasses `write`/`deny`                                                                                                                                           |
| `grant_ttl_hours`         | 24                                          | Chat grant lifetime, 1–168 hours                                                                                                                                                                 |
| `approval_ttl_minutes`    | 15                                          | Pending operation lifetime, 1–60 minutes                                                                                                                                                         |
| `owner_confirmation_form` | `true`                                      | Set `false` to stop apps from confirming deletes and renames with an in-app form; the owner then uses the confirmation page or terminal                                                          |
| `write_access`            | `token`                                     | Over HTTPS, `token` means a sign-in also needs the `obsidian.write` scope to write. `policy` means any owner sign-in with `obsidian.read` can write inside `write`, with the same chat approvals |

In chat mode `approve_existing` is a legacy field; the chat rules always control edits/deletion. Configuration is owner-controlled, outside the vault. SQLite state is stored in `journal/permissions.sqlite`; include WAL/SHM safely in consistent backups.

## Server fields and validation

Run `npx @ma7dev/obsidian-mcp config validate --config /path/config.yaml` before restarting.

| `server` field     | Default / requirement                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| `vault`            | Required filesystem path to an existing vault                                                            |
| `state`            | Required private state path outside the vault                                                            |
| `host`             | `127.0.0.1`; explicitly choose `0.0.0.0` for container networking. IPv6 `::1` and `::` are also accepted |
| `port`             | 18741; integer 1–65535                                                                                   |
| `sync_status_file` | Optional external monitor JSON; see [operations](OPERATIONS.md)                                          |

Relative filesystem paths resolve from the configuration directory. Unknown server fields are rejected. Keep TLS keys and OAuth client credentials outside the YAML and vault. [Policy example](../config/policy.example.yaml) enumerates hard read/write scopes, denials, legacy approval flag and chat defaults.

## Features that use more memory or CPU

The `features` section of the settings file turns heavier features on or off. Pick a `preset`, then override single switches. Over HTTPS, changes apply on the next request. A stdio session needs a restart. Changing these switches does not reset chat approvals.

```yaml
features:
  preset: standard # light, standard or full
  scan_cache: true # keep parsed notes in memory between calls
  vault_tools: true # tools that read every visible note
  graph_view: true # the clickable graph page for show_graph_tool
  semantic:
    enabled: true # search by meaning
    engine: managed # managed or external
    build: background # background, on_search or manual
    index_budget_seconds: 0
    model: ggml-org/embeddinggemma-300M-GGUF
    threads: 2
    idle_stop_minutes: 10
```

| Preset               | Scan cache | Vault tools | Graph view | Search by meaning                    |
| -------------------- | ---------- | ----------- | ---------- | ------------------------------------ |
| `light`              | off        | off         | off        | off                                  |
| `standard` (default) | on         | on          | on         | on only when `EMBEDDINGS_URL` is set |
| `full`               | on         | on          | on         | on                                   |

| Switch             | What it costs                                                                       | When it is off                                                                                                                                                                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scan_cache`       | About 4 MB of memory per 1 MB of visible note text, in each server process          | Every vault tool reads all notes again, about 1 s per call on 2,000 notes                                                                                                                                                                                                                                                          |
| `vault_tools`      | CPU to read and parse every visible note                                            | These tools are hidden: `find_notes_tool`, `find_similar_notes_tool`, `get_outgoing_links_tool`, `find_link_issues_tool`, `get_note_neighborhood_tool`, `show_graph_tool`, `find_link_path_tool`, `list_tags_tool`, `list_tasks_tool`, `resolve_note_tool`, `query_base_tool`. `search_notes_tool`, backlinks and stats still work |
| `graph_view`       | Very little                                                                         | `show_graph_tool` and its page are hidden                                                                                                                                                                                                                                                                                          |
| `semantic.enabled` | An embeddings engine: about 500 MB of memory while it runs, and CPU while it embeds | `find_similar_notes_tool` and the `mode` option of `find_notes_tool` are hidden                                                                                                                                                                                                                                                    |

Hidden tools are not listed at all, so the AI does not spend context on them.

### Search by meaning

Search by meaning finds notes about the same idea even when they use other words. When it is on, `find_notes_tool` blends word and meaning results by default (`mode: hybrid`), and you can ask for `mode: keyword` or `mode: semantic`. `find_similar_notes_tool` lists notes close in meaning to one note. If the engine fails, hybrid search returns word results with a `semantic_error` note.

| `semantic` field       | Default                                                                 | Meaning                                                                                                                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`               | `external` when `EMBEDDINGS_URL` is set, else `managed`                 | `managed`: the server starts [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server` on the first search, on this machine only, and stops it when idle. `external`: you run the engine and set `EMBEDDINGS_URL`         |
| `build`                | `background`                                                            | `background`: embed changed notes in the background at low priority. `on_search`: embed them during searches. `manual`: only `obsidian-mcp embeddings build`                                                                        |
| `index_budget_seconds` | 10 for `on_search`, else 0                                              | Most time one search may spend embedding changed notes, 0–120. Notes not embedded yet still show up in word results                                                                                                                 |
| `model`                | `EMBEDDINGS_MODEL`, or `ggml-org/embeddinggemma-300M-GGUF` when managed | Managed: a Hugging Face GGUF repository or an absolute `.gguf` path. External: the model name sent to the endpoint                                                                                                                  |
| `threads`              | Half the CPU cores, 1–8                                                 | CPU threads for the managed engine                                                                                                                                                                                                  |
| `idle_stop_minutes`    | 10                                                                      | Managed: stop the engine after this long without use                                                                                                                                                                                |
| `copy_index_from`      | none                                                                    | Absolute path to another `embeddings.sqlite` made with the same model. A new, empty index copies it once, only for notes this policy can see and that have not changed. Use it so a second app does not embed the whole vault again |

Managed mode needs `llama-server` on the `PATH` (on a Mac: `brew install llama.cpp`), or set `LLAMA_SERVER_PATH`. The first start downloads the model. Later starts take about 1–2 seconds. The engine listens only on `127.0.0.1` and needs a new random key each time it starts. The key is kept in a private file in the journal folder, not on the command line. All server processes for one vault share one engine. It runs at low priority with the thread cap above.

**Picking a model on a CPU-only machine.** EmbeddingGemma-300M gives the best results and works in many languages. On 14 CPU cores it embeds about 9 chunks a second, so a 2,000-note vault (about 17,000 chunks) takes about 30 minutes the first time. On a small 2–4 core server, expect 1.5–3 hours. `CompendiumLabs/bge-small-en-v1.5-gguf` is about 10 times faster but English only and a bit weaker. After the first build, only changed notes are embedded again. Changing the model embeds every note again.

For an engine you run yourself, set these in the server environment:

| Variable                  | Meaning                                                                                                                                                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMBEDDINGS_URL`          | An OpenAI-compatible `/embeddings` address, such as `http://127.0.0.1:8091/v1/embeddings`. Must use HTTPS unless the host is on this machine, a private network address or a one-word name such as a Docker service. No user name or password in the URL |
| `EMBEDDINGS_MODEL`        | Model name, such as `embeddinggemma`                                                                                                                                                                                                                     |
| `EMBEDDINGS_API_KEY_FILE` | Optional file holding a key, sent as a `Bearer` token                                                                                                                                                                                                    |

For Docker, the `embeddings` profile in `compose.yaml` runs llama.cpp in its own container; see [setup](SETUP.md#search-by-meaning-in-docker).

The server stores note vectors in `embeddings.sqlite` in the journal folder. It only embeds notes the read policy allows, and it drops notes that are deleted or hidden. `semantic_index.pending` in search results shows how many notes are still waiting. To embed a whole vault now, run `obsidian-mcp embeddings build --config /path/config.yaml`.
