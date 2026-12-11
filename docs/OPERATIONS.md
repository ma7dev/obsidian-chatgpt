# Operating a vault server

Use the CLI on the machine that owns the vault. Add `--config /path/config.yaml` to every command when using a non-default instance. Operator commands require local filesystem access; they are not exposed to the model.

| Command after `npx @ma7dev/obsidian-mcp`                                                                   | Purpose                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `config validate`                                                                                          | Validate YAML and warn about automatic-create folders outside write scope                                                        |
| `health`                                                                                                   | Report vault availability, unresolved operations and optional Sync evidence                                                      |
| `permissions list`                                                                                         | List up to 1,000 grants with hashed actor/chat identities                                                                        |
| `permissions explain --path Inbox/Test.md --action edit --token-scope read-write --actor HASH --chat HASH` | Explain chat policy; does not verify a revision or execute a write                                                               |
| `permissions revoke --id ID`                                                                               | Revoke the listed grant and record an audit event                                                                                |
| `operations list`                                                                                          | List up to 1,000 operations without note bodies                                                                                  |
| `operations inspect --id ID`                                                                               | Inspect the intended content, receipt and audit events; output is private                                                        |
| `operations approve --id ID [--reject]`                                                                    | Confirm (or reject) one pending delete or rename as the owner; the assistant then repeats the same call. Safe while the API runs |
| `operations reconcile --id ID --outcome applied --offline`                                                 | Verify disk evidence before recording a completed operation                                                                      |
| `operations reconcile --id ID --outcome not-applied --offline`                                             | Verify unchanged content before cancelling an operation                                                                          |
| `trash list`                                                                                               | List recovery copies                                                                                                             |
| `trash restore --id ID --offline`                                                                          | Verify checksum and restore through hard policy without overwriting                                                              |
| `locks clear --name write.lock --offline`                                                                  | Remove a stale write lock after stopping writers                                                                                 |

For every `--offline` command, **stop the API, Sync, and other writers first**. The flag is your assertion that writers are stopped, not an automatic process detector. `capture.lock` is also accepted by `locks clear`. Never clear a lock just because a request is slow.

SQLite and filesystem writes are separate transactions. A crash can leave an uncertain result. Inspect first; reconciliation checks recorded revisions and journal evidence, never blindly repeats a write. Missing capture receipts or ambiguous evidence require manual investigation. Reconciliation does not recreate permission grants. `unexpired` on a grant does not mean it matches the current configuration fingerprint. Legacy server proposal mode is not evaluated by the chat permission explanation command.

## Request log

Each HTTPS request and each tool call writes one JSON line to stderr:

```json
{"ts":"2026-12-11T15:00:00.000Z","event":"http","route":"mcp","actor":"3f2a9c01b7de","scope":"read-write","rpc":"tools/call","tool":"read_note_tool","http_method":"POST","status":200,"ms":12}
{"ts":"2026-12-11T15:00:00.000Z","event":"tool","tool":"read_note_tool","outcome":"ok","actor":"3f2a9c01b7de","chat":"91be0c44d2aa","ms":9}
```

`outcome` is `ok`, `error` or `approval_required`. Failed sign-ins show `status` 401 with `auth` set to `missing` or `invalid`. Successful `/healthz` checks are not logged. Read them with `docker compose logs vault`. Set `AUDIT_LOG=off` to disable the log.

## Liveness

`GET /healthz` needs no token. It returns `{"status":"ok"}` (200) when the vault directory is readable, or `{"status":"unavailable"}` (503) when it isn't. It never returns counts, paths or versions. The Docker image runs `node dist/healthcheck.js` against it every 30 seconds. The probe reads `HOST` and `PORT` from the container environment, so keep `server.port` at 18741 in Docker or set `PORT` to match.

## Sync evidence

`get_health_tool` is read-only and does not return notes or secrets. A healthy API does not prove delivery to another device. Configure optional `server.sync_status_file` outside the vault, written by your own trusted monitor:

```json
{
  "observed_at": "2026-12-08T12:00:00Z",
  "process_running": true,
  "last_activity_at": null,
  "last_success_at": null
}
```

Write the file atomically. Observations older than five minutes are stale. A running process or recent log line is not a successful synchronization; leave success null unless verified. Device delivery always remains unverified by this tool. Direct HTTP deployments use `SYNC_STATUS_PATH`.

## Deployment helpers

The repository includes opt-in [npm updater](../deploy/autoupdate/README.md) and [encrypted backup commands](../deploy/backup/README.md). Neither is enabled by installing the npm package. Download these helpers from a reviewed repository revision. Keep configuration, credentials and runtime state outside the checkout.

## Rename recovery

Rename plans live outside the vault in `journal/renames/<plan-id>.json`, bound to actor/chat and policy, with a 15-minute application window. They contain exact preimages, intended content and scanned revisions. Normal deletion approvals and naming configuration are unchanged. Rename always needs its own approval even with a note/folder grant.

A partial failure leaves `journal/write.lock`, a `*-rename-started.json` record, and an uncertain permission operation. Stop API and Sync before repair; preserve a recovery copy. Inspect the plan and actual files, then explicitly finish the intended changes or restore the preimages without overwriting newer user edits. Check capture receipts point to the chosen old/new location. `operations reconcile --offline --id <operation-id> --outcome applied|not-applied` verifies every affected file and the absent source/destination; it refuses partial states. After successful reconciliation, inspect the lock and remove it **only when its `rename_id` matches this recovered plan** and no other writer is running. Restart API and Sync and verify independently. Do not retry the original mutation to repair partial work. Renames do not automatically migrate immutable historical operation records or external applications' saved paths.
