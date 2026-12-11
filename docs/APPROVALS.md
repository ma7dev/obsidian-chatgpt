# Chat-scoped permissions

YAML defines owner-controlled limits. SQLite remembers chat grants, exact pending operations, receipts and audit events outside the vault. Chat approval for creates and edits is **reported by the trusted host**, not independently verified human consent. A token holder or malicious host can report approval; this is not a defense against either. Deletes and renames are different: only the owner can confirm them (see [Owner confirmation](#owner-confirmation-for-deletes-and-renames)).

## Configure

New CLI instances use chat mode but remain read-only until writes are explicitly enabled:

```sh
npx @ma7dev/obsidian-mcp init --vault /path/to/vault --write --inbox Inbox --timezone UTC --auto-create Inbox/
```

`--auto-create` can be repeated. Initialization also limits the hard write scope to these folders. To permit asking for access elsewhere, explicitly widen `policy.write` in the external YAML. Chat grants can never widen that hard scope.

```yaml
policy:
  version: 1
  read: ["*"]
  write: ["Inbox/", "Projects/"]
  deny: []
  deny_write_names: [AGENTS.md, CLAUDE.md, _AI_INSTRUCTIONS.md]
  approval_mode: chat
  approve_existing: true
  auto_create_directories: ["Inbox/"]
  grant_ttl_hours: 24
  approval_ttl_minutes: 15
```

### Let the YAML decide writes

By default, an HTTPS sign-in also needs the `obsidian.write` scope before any write. Some apps only ask for `obsidian.read`, and then every save fails with "This sign-in allows reading only". To make the YAML the only baseline, add this to the policy:

```yaml
write_access: policy
```

Then an owner sign-in with `obsidian.read` can write, but only inside `policy.write`, and each chat still follows the rules below. Deletes and renames still need your own confirmation. Sign-in checks do not change: the token must come from your issuer, for your account (`OAUTH_OWNER_SUBJECT`) and from an allowed app (`OAUTH_CLIENT_IDS`). Changing this setting resets existing chat grants.

| Action                                                                                  | Rule                                                                            |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Read/search                                                                             | Token and hard read policy apply                                                |
| Create inside automatic-create folders                                                  | Immediate within hard write policy                                              |
| Edit a note stamped with this connection's `capture.agent` tag in the capture directory | Allowed for that agent without a new chat approval                              |
| Edit a note created or approved in this chat                                            | Allowed while its note grant is valid                                           |
| Create/edit under a chat folder grant                                                   | Allowed while the folder grant is valid                                         |
| Other create/edit                                                                       | Return `approval_required`; leave the file unchanged                            |
| Delete or rename                                                                        | Always needs the owner's own confirmation for that exact operation and revision |
| Missing chat identity                                                                   | No chat grants or approval; automatic creation can still proceed                |

An old inbox note does not get edit permission merely because it is in the inbox. Folder grants include descendant folders and allow create/edit only. Successful note writes renew that note's grant; folder grants expire at their recorded deadline. TTLs use server time. The HTTPS server applies policy and settings changes on the next request; restart stdio sessions.

## One inbox, many agents

Give each connection its own short `capture.agent` label (for example `chatgpt`, `gemini` or `cursor`) and put `{agent}` in the filename template:

Local stdio connections set one `capture.agent` each (`cursor`, `antigravity`, …).

A shared OAuth vault maps each allowed client id to a tag:

```yaml
settings:
  capture:
    directory: 00 inbox
    filename: "{date} {time} ({agent}) {title}.md"
    alternate_filename: "({agent}) {title}.md"
    agents:
      chatgpt-obsidian: chatgpt
      gemini-obsidian-trial: gemini
policy:
  write: ["00 inbox/"]
  auto_create_directories: ["00 inbox/"]
  write_access: policy
```

New notes look like `00 inbox/2026-12-11 2154 (chatgpt) Title.md`. That connection can create in the inbox and edit notes that carry its tag. It cannot edit another agent's tagged notes, even with a folder grant. Deletes and renames still need your own confirmation.

## Chat approval

1. A blocked operation returns an `approval_id`, action and target. ChatGPT describes the requested change and asks the user in chat.
2. Only after explicit approval, the host calls `approve_operation_tool` with that ID and `approve: true`. Rejection permanently marks that operation rejected. This tool can reject a delete or rename, but it can never approve one.
3. The server rechecks token, policy, revision, identity and expiry, then claims the operation once and applies its stored arguments.
4. `request_folder_access_tool` requests a create/edit grant for one directory. It goes through the same approval flow; it never grants deletion.

For HTTPS, the server binds grants to the verified issuer, user and OAuth client ID, vault path and host-provided chat metadata. Refreshing an OAuth token keeps the same actor identity. The server trusts the authenticated app to report chat identity faithfully. Absent, empty or oversized session metadata fails closed for chat grants.

Policy and settings fingerprints invalidate prior grants and pending approvals when configuration changes. Returning to exactly the same configuration can make an unexpired grant applicable again. There is no inference that a transport connection is a chat, and no global shared-chat fallback. Clients without host session metadata cannot retain chat grants. The explicit `missing_chat_approval: operation` option permits single-operation approval without grants; the default is `deny`. See [client connections](CLIENTS.md).

## Owner confirmation for deletes and renames

A model cannot approve a delete or a rename by itself. The server asks the owner in one of three ways:

1. **Confirmation form.** If the app supports MCP form elicitation, it shows a "Yes, do this" form that names the note (and, for renames, every file that changes). Confirming runs the change. Declining, cancelling, or submitting with the box unchecked runs nothing and leaves it pending. An in-app "no" never rejects for good, because some apps send "decline" when their own timer ends. To reject for good, use the page, the terminal (`--reject`), or `approve_operation_tool` with `approve: false`.
2. **Confirmation page.** Otherwise the result includes a `confirmation_url`. The owner opens it, signs in again with Keycloak, and presses Confirm or Reject. The page only accepts the owner's account (`OAUTH_OWNER_SUBJECT`) and a sign-in less than five minutes old. Set it up as described in [OAuth](OAUTH.md#owner-confirmation-page). Without that setup there is no link.
3. **Terminal.** On the server, run the `terminal_command` from the result, `obsidian-mcp operations approve --id OPERATION_ID`. Add `--reject` to reject it. With Docker, run it inside the container.

After a confirmation, the model repeats the exact same call, and the change runs once. A confirmation counts only for that operation and only within `approval_ttl_minutes`. If the note changes, it is a new operation and needs a new confirmation.

The form is shown by your app. It proves the app asked you, but a modified or malicious app could fake the answer. The confirmation page and the terminal do not depend on the app: the page checks a fresh owner sign-in, and the terminal needs server access. Use one of these when you do not trust the app. To turn the form off for every app, set `owner_confirmation_form: false` in the policy.

### Get a push notification

To get a phone alert when a delete or rename is waiting, point the server at an [ntfy](https://ntfy.sh) topic:

| Variable          | Value                                                                   |
| ----------------- | ----------------------------------------------------------------------- |
| `NTFY_URL`        | HTTPS topic URL, for example `https://ntfy.sh/a-long-random-topic-name` |
| `NTFY_TOKEN_FILE` | Optional file with an ntfy access token, outside the vault              |

The alert says only "A delete (or rename) in your vault is waiting for your confirmation." It never names notes, because anyone who knows a public topic name can read it. Tapping it opens the confirmation page, which still needs your sign-in. Without the page, the alert shows the terminal command. You get one alert per operation within the approval time limit, not one per retry. No alert is sent when the app shows the in-app form. Use a long random topic name, or a private ntfy server with a token.

## Deterministic state and recovery

Operation IDs are hashes of identity, configuration and canonicalized arguments. Identical requests return completed receipts; a changed revision or payload describes another operation. Capture request IDs are namespaced by identity and chat. Receipts describe the completed operation, not a fresh assertion that its content still exists unchanged.

SQLite atomically claims pending operations and commits completion with grants and audit events. A concurrent duplicate cannot execute twice. Rejected operations stay rejected. An expired request can be made again: it reopens as a new pending request and needs a fresh explicit approval, because an expired approval ID is never honored. A write that fails before the note is touched, such as a held write lock, a revision conflict or an existing destination, is recorded `not_applied` and can be requested again the same way. Any other failed or interrupted execution stays `uncertain` or `running`, blocking blind retries. Reconcile the stored operation, current note and filesystem journal before administrator recovery. Operator reconciliation is available through the CLI; no automatic reconciliation or cleanup runs.

Markdown and SQLite do not share an atomic transaction. A crash after the file write but before recording completion requires reconciliation. Existing revision checks also cannot make writes atomic with an independent Sync client. Back up the vault, journal and SQLite state using a consistent snapshot. They contain private note contents; never commit them.

Deletion retains a recovery copy under `journal/trash/`. Approval grants and recovery copies do not sync to devices. `saved` confirms a server write, not Obsidian Sync delivery.

## Migration

Existing YAML without `approval_mode` retains legacy `server` proposal mode. Use `chat` mode for a trusted host that supplies conversation metadata. Server proposal mode remains available for clients that handle its approval response.

ChatGPT can still display its own tool confirmation according to app settings; the plugin cannot guarantee that the host will never show additional prompts. Live ChatGPT session metadata and phone behavior require separate acceptance tests.
