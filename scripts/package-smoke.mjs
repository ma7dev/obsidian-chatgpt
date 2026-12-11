// Test the actual package through npx in an isolated directory. Never print tokens.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import assert from "node:assert/strict";
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "obsidian-package-"));
let client;
try {
  const packed = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", dir], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }),
  )[0];
  for (const f of packed.files)
    assert.ok(
      /^(dist\/(?:upstream\/)?[^/]+\.js|config\/[^/]+\.example\.yaml|docs\/[^/]+\.md|skills\/[^/]+\/SKILL\.md|README\.md|CHANGELOG\.md|SECURITY\.md|NOTICE\.md|LICENSE|package\.json)$/.test(
        f.path,
      ),
      `Unexpected package file: ${f.path}`,
    );
  assert.ok(
    !packed.files.some((f) => /portal|auth\.js|setup-server/.test(f.path)),
  );
  const archive = path.join(dir, packed.filename),
    config = path.join(dir, "config.yaml"),
    vault = path.join(dir, "vault");
  await fs.mkdir(vault);
  const prefix = ["--yes", "--package", archive, "obsidian-mcp"];
  const run = (...args) =>
    execFileSync("npx", [...prefix, ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  assert.match(
    run("--help"),
    /HTTPS requires an OAuth issuer and TLS certificate/,
  );
  const initial = run("init", "--vault", vault, "--config", config);
  assert.doesNotMatch(initial, /ovt_/);
  await fs.writeFile(path.join(vault, "Smoke.md"), "Packaged server works");
  client = new Client(
    { name: "package-smoke", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StdioClientTransport({
      command: "npx",
      args: [...prefix, "serve", "--transport", "stdio", "--config", config],
      cwd: dir,
    }),
  );
  const result = await client.callTool({
    name: "read_note_tool",
    arguments: { path: "Smoke.md" },
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.content, "Packaged server works");
  console.log(
    `Package smoke passed: ${packed.files.length} allowlisted files; npx init and modern stdio read.`,
  );
} finally {
  await client?.close();
  await fs.rm(dir, { recursive: true, force: true });
}
