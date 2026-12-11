---
name: obsidian-mcp-setup
description: Set up, connect, migrate or troubleshoot an Obsidian MCP server. Use for installation, YAML permissions, client connections, Sync and deployment; not for ordinary vault note editing.
---

# Obsidian MCP setup

Deliver a working connection using the owner's chosen vault, host and client. Preserve an existing deployment and its credentials. This skill does not authorize purchases, publication, extra integrations or changes to real notes beyond the user's request.

## Find the installation

Locate the user's `obsidian-mcp` checkout or installed `@ma7dev/obsidian-mcp` package. Read its `AGENTS.md` if present and the relevant documentation below. Paths in this skill are relative to that project root, not the installed skill folder. If no source is available, use the matching release of https://github.com/ma7dev/obsidian-mcp; do not assume a maintainer's local paths or server.

Inspect the package version, Node version (24+), existing config location, running service and selected client before editing. Reuse an existing config; `init` is for new instances and intentionally refuses to overwrite. Ask only for missing choices that affect the result: vault path, local versus always-on hosting, target client and allowed write scope. Keep each owner's choices in external YAML.

| Task | Read at the project root |
|---|---|
| Install, HTTPS, Docker or Sync | `docs/SETUP.md` |
| YAML, filenames, timezone or byte limits | `docs/CONFIGURATION.md`, `config/server.example.yaml` |
| ChatGPT / Claude / Gemini / stdio | `docs/CLIENTS.md` |
| Approval behavior | `docs/APPROVALS.md` |
| OAuth (including Keycloak) | `docs/OAUTH.md` |
| Recovery, locks, health or grants | `docs/OPERATIONS.md` |
| Automatic updates / backups | Relevant `deploy/autoupdate/README.md` or `deploy/backup/README.md` |

## Configure and connect

For a new instance, initialize with `npx @ma7dev/obsidian-mcp init --vault /absolute/vault --config /absolute/config.yaml`. Start HTTP with `serve --config ...`, or local stdio with `serve --transport stdio --config ...`. Use the same config path on every CLI command. Check `--help` against the installed version before using an option.

Keep read-only defaults unless writes are requested. Choose the capture directory, timezone, filename formats, byte limits and hard read/write scopes from the owner's requirements. Automatic-create folders never bypass hard policy. Validate with `config validate --config ...` before restart. Config, state, tokens and journals must be outside the vault and untracked.

For remote access, use HTTPS. For OAuth-capable clients, use an existing issuer and a dedicated client registration. Confirm that the issuer issues the exact public MCP URL as the token audience. Set the OAuth client allowlist. Configure TLS through the origin and verify each client on staging before cutting over. Keep client secrets and login credentials in a protected terminal or secret store. If the environment cannot transfer a credential privately, let the owner perform that step.

Do not infer a chat identity from an HTTP connection, stdio process or client name. Trusted hosts may supply `dev.ma7.mcp/conversation`; existing ChatGPT metadata is compatible. Without reliable conversation metadata, retain `missing_chat_approval: deny` unless the owner chooses the documented `operation` fallback. That fallback approves exact operations and never retains grants. Host-reported approval is not independently verified human consent.


## Verify the requested setup

For MCP 2026-07-28, verify `server/discover` and tool listing through the actual connection. Confirm legacy initialization is rejected.

Use a disposable synthetic vault for development (`npm test`, and `npm run test:package` when packaging changes). On the chosen deployment, check unauthenticated rejection, authenticated version/health and a bounded read first. If writes are in scope, create one clearly identified synthetic note, read it, edit with the returned revision, and confirm the result. Test cross-chat isolation and deletion confirmation without treating a host prompt as permission to bypass the gate; only the owner can confirm deletes and renames. Follow the host's actual approval mechanism.

Report each layer separately: protocol tests, signed-in client connection, filesystem save and device Sync. A running Sync process does not prove delivery; verify a synthetic note on another device and an edit back before claiming a round trip. Do not start a second Sync process against the same vault/state.

For migrations, preserve a consistent recovery copy before moving state and stop all relevant writers. Do not blindly retry uncertain writes, clear active locks, restore old SQLite over newer data or delete the only recovery copy. Use the documented operator commands and their evidence checks. Prepare backups or updater settings only within the requested scope; do not silently enable schedules or cleanup.

Finish with the installed version, config location without secrets, connection method, checks passed, exact remaining blocker if any and rollback/recovery location when a deployment changed. A successful build is not a successful production connection.
