# Connect an MCP client

Remote clients must support MCP `2026-07-28` and native OAuth account
linking. Local stdio also accepts the older `2025-11-25` handshake. Client
support can vary by product, surface and version. Verify ChatGPT, Gemini and
Cursor individually before a production cutover.

| Client         | Transport           | Owner confirmation form                     | Last checked |
| -------------- | ------------------- | ------------------------------------------- | ------------ |
| Cursor desktop | stdio, `2025-11-25` | Yes. Delete and rename confirmed in the app | 2026-12-11   |

Cursor stops waiting for a tool after about two minutes. The server stops
waiting for the form after 100 seconds and returns the terminal command
instead. If Cursor sends "decline" when its own timer ends, nothing runs and
the operation stays pending.

## Local stdio

Initialize once, then use this process in a client's `mcpServers` configuration:

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "npx",
      "args": [
        "--yes",
        "@ma7dev/obsidian-mcp",
        "serve",
        "--transport",
        "stdio",
        "--config",
        "/absolute/path/config.yaml"
      ]
    }
  }
}
```

The local operating-system user is the authority for stdio. No token is sent over stdio. Do not run a local stdio server against a second unsynchronized copy and expect cloud access. Configuration still controls all paths and writes.

## Remote HTTPS

Configure the public MCP URL in your app's native OAuth connector and link the
account at the issuer. See [OAuth setup](OAUTH.md). The previous hosted
URL-and-token gateway is retired from this checkout.

## Permission behavior

A connection is not a conversation. No process ID, HTTP connection, or client name is promoted into a chat identity.

| Host capability                    | Behavior                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Reliable per-conversation metadata | Send `_meta["dev.ma7.mcp/conversation"]` on every tool call; namespace by authenticated user. Chat grants remain isolated. |
| No conversation metadata           | Reads and configured automatic captures work. Other operations fail closed by default.                                     |
| Explicit per-operation fallback    | Set `policy.missing_chat_approval: operation` to permit exact-operation approval with no reusable grants.                  |

The fallback is opt-in. Each edit requires a new explicit user approval for its exact arguments and revision. Folder grants remain unavailable without conversation identity. Edit approval is still reported by the trusted client/model, not a signed human-consent receipt. Deletes and renames always need the owner's own confirmation, through an MCP form, the confirmation page or the terminal; see [owner confirmation](APPROVALS.md#owner-confirmation-for-deletes-and-renames). Grant read-only OAuth scope by default. A rejected, expired, or uncertain operation is not silently retried.

Both HTTP and stdio accept the provider-neutral metadata extension. Do not put conversation identifiers in model-facing tool arguments. Static headers or a permanent stdio process identifier are unsuitable substitutes for per-conversation metadata.
