import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";
import os from "node:os";
import path from "node:path";
import { loadPolicy } from "../dist/policy.js";
import { Vault } from "../dist/vault.js";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { startMcp } from "./fixtures/https-mcp.mjs";

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vault-ts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "vault");
  await fs.mkdir(root);
  return {
    root,
    journal: path.join(dir, "journal"),
    vault: new Vault(
      root,
      path.join(dir, "journal"),
      loadPolicy("test/fixtures/write-policy.yaml", root),
    ),
  };
}
test("create, revision guards, journal and restricted paths", async (t) => {
  const { vault, journal, root } = await fixture(t);
  const name = "00 inbox/Hello.md";
  await vault.write(name, "Hello", undefined, true);
  await assert.rejects(vault.write(name, "overwrite", undefined, true));
  const before = await vault.read(name);
  await vault.write(name, "Updated", before.revision);
  await assert.rejects(vault.write(name, "stale", before.revision));
  assert.equal((await vault.read(name)).content, "Updated");
  for (const bad of [
    "../escape.md",
    "_private/secret.md",
    "00 inbox/../escape.md",
    "00 inbox/AGENTS.md",
    "/tmp/escape.md",
  ])
    await assert.rejects(vault.write(bad, "bad", undefined, true));
  await fs.symlink(os.tmpdir(), path.join(root, "00 inbox", "escape"));
  await assert.rejects(
    vault.write("00 inbox/escape/no.md", "bad", undefined, true),
  );
  assert.equal((await vault.search("Updated")).matches.length, 1);
  assert.equal(
    (await fs.readdir(journal)).filter((s) => s.endsWith("-prepared.json"))
      .length,
    2,
  );
});
test("stdio server exits when its input closes, even mid-build", async (t) => {
  const { root, journal } = await fixture(t);
  const dir = path.dirname(root);
  await fs.writeFile(path.join(root, "Note.md"), "# Note\nSome text.\n");
  const engine = path.join(dir, "llama-server");
  const pidFile = path.join(dir, "engine.pid");
  await fs.writeFile(
    engine,
    `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 600\n`,
    {
      mode: 0o755,
    },
  );
  const settings = path.join(dir, "settings.yaml");
  await fs.writeFile(
    settings,
    "version: 1\nfeatures:\n  semantic:\n    enabled: true\n    engine: managed\n    build: background\n",
  );
  const child = spawn(process.execPath, [path.resolve("dist/server.js")], {
    env: {
      ...process.env,
      VAULT_PATH: root,
      PLUGIN_JOURNAL_PATH: journal,
      POLICY_PATH: path.resolve("test/fixtures/write-policy.yaml"),
      SETTINGS_PATH: settings,
      LLAMA_SERVER_PATH: engine,
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  t.after(() => child.kill());
  child.stdin.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    }) + "\n",
  );
  await once(child.stdout, "data");
  for (let i = 0; i < 100 && !(await exists(pidFile)); i++)
    await setTimeout(50);
  const enginePid = Number(await fs.readFile(pidFile, "utf8"));
  child.stdin.end();
  const [code] = await Promise.race([
    once(child, "exit"),
    setTimeout(5000).then(() => assert.fail("server kept running")),
  ]);
  assert.equal(code, 0);
  await setTimeout(200);
  assert.throws(() => process.kill(enginePid, 0), "engine kept running");
});
const exists = (file) =>
  fs.access(file).then(
    () => true,
    () => false,
  );
test("real MCP stdio: discovery, create, append, patch, search and denied tools", async (t) => {
  const { root, journal } = await fixture(t);
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = () =>
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve("dist/server.js")],
      env: {
        VAULT_PATH: root,
        PLUGIN_JOURNAL_PATH: journal,
        POLICY_PATH: path.resolve("test/fixtures/write-policy.yaml"),
      },
    });
  const legacy = new Client({ name: "legacy-test", version: "1" });
  try {
    await legacy.connect(transport());
    assert.equal((await legacy.listTools()).tools.length, 37);
  } finally {
    await legacy.close();
  }
  await client.connect(transport());
  t.after(() => client.close());
  const call = async (name, args) => client.callTool({ name, arguments: args });
  const data = (r) => {
    assert.equal(r.isError, undefined, JSON.stringify(r));
    return JSON.parse(r.content[0].text);
  };
  assert.equal((await client.listTools()).tools.length, 37);
  const first = data(
    await call("capture_note_tool", {
      title: "Test",
      content: "# Test",
      request_id: "stdio-test",
    }),
  );
  const name = first.path;
  const appended = data(
    await call("append_to_note_tool", {
      path: name,
      content: "Hello",
      expected_revision: first.revision,
    }),
  );
  assert.equal(
    (
      await call("append_to_note_tool", {
        path: name,
        content: "bad",
        expected_revision: first.revision,
      })
    ).isError,
    true,
  );
  data(
    await call("patch_note_text_tool", {
      path: name,
      find: "Hello",
      replace: "World $&",
      expected_revision: appended.revision,
    }),
  );
  assert.equal(
    data(await call("read_note_tool", { path: name })).content,
    "# Test\nWorld $&",
  );
  assert.equal(
    data(await call("search_notes_tool", { query: "World" })).matches.length,
    1,
  );
  assert.equal(
    (await call("read_note_tool", { path: "_private/secret.md" })).isError,
    true,
  );
  assert.equal((await call("delete_note_tool", { path: name })).isError, true);
});

test("HTTPS accepts bounded stateless requests", async (t) => {
  const { root, journal } = await fixture(t);
  const { sign, rpc, send } = await startMcp(t, path.dirname(root), {
    VAULT_PATH: root,
    PLUGIN_JOURNAL_PATH: journal,
    POLICY_PATH: path.resolve("test/fixtures/write-policy.yaml"),
  });
  const token = await sign();
  const call = async (method, params) =>
    (await rpc(token, method, params)).json().result;
  assert.equal((await call("tools/list", {})).tools.length, 37);
  const created = await call("tools/call", {
    name: "capture_note_tool",
    arguments: {
      title: "HTTPS",
      content: "x".repeat(1024 * 1024),
      request_id: "https-test",
    },
  });
  assert.equal(created.isError, undefined);
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  for (const body of ["null", "[]", "{}"])
    assert.equal((await send("/mcp", { headers, body })).status, 400);
  const read = await call("tools/call", {
    name: "read_note_tool",
    arguments: { path: JSON.parse(created.content[0].text).path },
  });
  assert.equal(read.structuredContent.content, "x".repeat(16 * 1024));
  assert.equal(read.structuredContent.total_bytes, 1024 * 1024);
  assert.equal(
    (
      await send("/mcp", {
        headers,
        body: "x".repeat(6 * 1024 * 1024 + 64 * 1024 + 1),
      })
    ).status,
    413,
  );
});

test("YAML policy denies protected paths in reads, writes, listings and search", async (t) => {
  const { root, journal } = await fixture(t);
  const policyFile = path.join(path.dirname(root), "policy.yaml");
  await fs.copyFile("test/fixtures/write-policy.yaml", policyFile);
  const vault = new Vault(root, journal, loadPolicy(policyFile, root));
  await fs.mkdir(path.join(root, "_private"));
  await fs.writeFile(path.join(root, "_private", "Secret.md"), "sentinel");
  await fs.writeFile(path.join(root, "AGENTS.md"), "Read-only guidance");
  await vault.write("Projects/One.md", "visible", undefined, true);
  assert.equal((await vault.read("Projects/One.md")).content, "visible");
  assert.deepEqual(await vault.list(), ["AGENTS.md", "Projects/One.md"]);
  assert.deepEqual((await vault.search("sentinel")).matches, []);
  await assert.rejects(vault.read("_private/Secret.md"));
  await assert.rejects(vault.write("_private/Secret.md", "x", undefined, true));
  await assert.rejects(vault.write("Projects/AGENTS.md", "x", undefined, true));
  await fs.writeFile(
    policyFile,
    'version: 1\nread: ["*"]\nwrite: ["*"]\ndeny: []\ndeny_write_names: []\nunknown: true\n',
  );
  assert.throws(() => loadPolicy(policyFile, root));
  await fs.copyFile(
    "config/policy.example.yaml",
    path.join(root, "policy.yaml"),
  );
  assert.throws(() => loadPolicy(path.join(root, "policy.yaml"), root));
});
