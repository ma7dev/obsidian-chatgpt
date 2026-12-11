# Provenance

This TypeScript implementation was developed from a private adaptation of [ykoellmann/obsidian-mcp](https://github.com/ykoellmann/obsidian-mcp), originally pinned at `b4c76f72d8ae45490b1b5f21cac658518d53d931`.

The upstream MIT license and copyright are retained in `LICENSE`. The standalone TypeScript service, policy gate, journal, deployment configuration are provided here under the same MIT terms. This export contains source and synthetic tests, not the private deployment's Git history or runtime data.

Obsidian Headless, the MCP SDK, jose, and other dependencies retain their own licenses. No Obsidian binaries or vault data are bundled; the container installs the pinned official npm client. Obsidian Sync requires the owner's separate subscription.

## MCP Connector modules

`src/upstream/` adapts `headless/{linkResolution,parseMetadata,renameLinks,frontmatterEdit}.ts` from [istefox/obsidian-mcp-connector](https://github.com/istefox/obsidian-mcp-connector), commit `4aff1a3c890f83f85025d286a92f9cd11e96d3d8`. Changes: ESM import suffixes, metadata long-line guard, YAML alias expansion disabled, and YAML document edits preserving comments and scalar styles. No upstream server, authentication, filesystem adapter or model runtime is included. Upstream-derived regression fixtures retain attribution.

MIT License

Copyright (c) 2026 Stefano Ferri

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
