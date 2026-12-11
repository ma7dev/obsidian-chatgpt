# Chat-scoped permissions

YAML defines owner-controlled limits. SQLite remembers chat grants, exact pending operations, receipts and audit events outside the vault. Chat approval is **reported by the trusted host**, not independently verified human consent. A token holder or malicious host can report approval; this is not a defense against either.

## Configure

New CLI instances use chat mode but remain read-only until writes are explicitly enabled:

```sh
npx @ma7dev/obsidian-mcp init --vault /path/to/vault --write --inbox Inbox --timezone UTC --auto-create Inbox/
```

`--auto-create` can be repeated. Initialization also limits the hard write scope to these folders. To permit asking for access elsewhere, explicitly widen `policy.write` in the external YAML. Chat grants can never widen that hard scope.

```yaml
policy:
  version: 1
  read: ['*']
  write: ['Inbox/', 'Projects/']
  deny: []
  deny_write_names: [AGENTS.md, CLAUDE.md, _AI_INSTRUCTIONS.md]
  approval_mode: chat
  approve_existing: true
  auto_create_directories: ['Inbox/']
  grant_ttl_hours: 24
  approval_ttl_minutes: 15
```

| Action | Rule |
|---|---|
| Read/search | Token and hard read policy apply |
| Create inside automatic-create folders | Immediate within hard write policy |
| Edit a note created or approved in this chat | Allowed while its note grant is valid |
| Create/edit under a chat folder grant | Allowed while the folder grant is valid |
| Other create/edit | Return `approval_required`; leave the file unchanged |
| Delete | Always request a separate approval bound to that operation and revision |
| Missing chat identity | No chat grants or approval; automatic creation can still proceed |

An old inbox note does not get edit permission merely because it is in the inbox. Folder grants include descendant folders and allow create/edit only. Successful note writes renew that note's grant; folder grants expire at their recorded deadline. TTLs use server time. The HTTPS server applies policy and settings changes on the next request; restart stdio sessions.

## Chat approval

1. A blocked operation returns an `approval_id`, action and target. ChatGPT describes the requested change and asks the user in chat.
2. Only after explicit approval, the host calls `approve_operation_tool` with that ID and `approve: true`. Rejection permanently marks that operation rejected.
3. The server rechecks token, policy, revision, identity and expiry, then claims the operation once and applies its stored arguments.
4. `request_folder_access_tool` requests a create/edit grant for one directory. It goes through the same approval flow; it never grants deletion.

For HTTPS, the server binds grants to the verified issuer, user and OAuth client ID, vault path and host-provided chat metadata. Refreshing an OAuth token keeps the same actor identity. The server trusts the authenticated app to report chat identity faithfully. Absent, empty or oversized session metadata fails closed for chat grants.

Policy and settings fingerprints invalidate prior grants and pending approvals when configuration changes. Returning to exactly the same configuration can make an unexpired grant applicable again. There is no inference that a transport connection is a chat, and no global shared-chat fallback. Clients without host session metadata cannot retain chat grants. The explicit `missing_chat_approval: operation` option permits single-operation approval without grants; the default is `deny`. See [client connections](CLIENTS.md).

## Deterministic state and recovery

Operation IDs are hashes of identity, configuration and canonicalized arguments. Identical requests return completed receipts; a changed revision or payload describes another operation. Capture request IDs are namespaced by identity and chat. Receipts describe the completed operation, not a fresh assertion that its content still exists unchanged.

SQLite atomically claims pending operations and commits completion with grants and audit events. A concurrent duplicate cannot execute twice. Rejected operations stay rejected. An expired request can be made again: it reopens as a new pending request and needs a fresh explicit approval, because an expired approval ID is never honored. A write that fails before the note is touched, such as a held write lock, a revision conflict or an existing destination, is recorded `not_applied` and can be requested again the same way. Any other failed or interrupted execution stays `uncertain` or `running`, blocking blind retries. Reconcile the stored operation, current note and filesystem journal before administrator recovery. Operator reconciliation is available through the CLI; no automatic reconciliation or cleanup runs.

Markdown and SQLite do not share an atomic transaction. A crash after the file write but before recording completion requires reconciliation. Existing revision checks also cannot make writes atomic with an independent Sync client. Back up the vault, journal and SQLite state using a consistent snapshot. They contain private note contents; never commit them.

Deletion retains a recovery copy under `journal/trash/`. Approval grants and recovery copies do not sync to devices. `saved` confirms a server write, not Obsidian Sync delivery.

## Migration

Existing YAML without `approval_mode` retains legacy `server` proposal mode. Use `chat` mode for a trusted host that supplies conversation metadata. Server proposal mode remains available for clients that handle its approval response.

ChatGPT can still display its own tool confirmation according to app settings; the plugin cannot guarantee that the host will never show additional prompts. Live ChatGPT session metadata and phone behavior require separate acceptance tests.
