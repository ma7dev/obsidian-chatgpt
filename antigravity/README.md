# Obsidian Vault for Antigravity

This plugin runs the Obsidian MCP server on your computer and connects it to Antigravity. You can search and read your notes, and the vault graph opens in the side panel of the Antigravity App.

## Before you install

1. Install Node.js 24 or newer.
2. Make a config file. It is read-only unless you add `--write`:

   ```sh
   npx -y @ma7dev/obsidian-mcp init --vault /path/to/your/vault
   ```

   This writes `~/.config/obsidian-mcp/config.yaml`. The plugin uses that file. Edit its `policy` to choose which folders the AI can read. See [configuration](https://github.com/ma7dev/obsidian-mcp/blob/main/docs/CONFIGURATION.md).

## Install

From a copy of this repository:

```sh
agy plugin install ./antigravity
```

Then ask "Show the graph of my vault". The graph opens beside the chat. You can also open it from **Plugins** in the left sidebar. Click a note to open it in Obsidian or load its links.

Only the Antigravity App draws the graph. The Antigravity IDE and CLI get the same data as text.

## Privacy

The server runs on your computer. Note text that your policy allows is sent to the AI model you use in Antigravity.
