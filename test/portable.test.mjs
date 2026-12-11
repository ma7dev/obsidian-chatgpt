import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { parse, stringify } from "yaml";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
test("CLI stdio reads shared YAML and isolates neutral conversation metadata per request", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "obsidian-portable-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const vault = path.join(dir, "vault"),
    config = path.join(dir, "config.yaml");
  await fs.mkdir(vault);
  execFileSync(
    process.execPath,
    ["dist/cli.js", "init", "--vault", vault, "--config", config, "--write"],
    { stdio: "pipe" },
  );
  const c = parse(await fs.readFile(config, "utf8"));
  c.policy.missing_chat_approval = "operation";
  await fs.writeFile(config, stringify(c));
  const client = new Client(
    { name: "neutral-client", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      path.resolve("dist/cli.js"),
      "serve",
      "--config",
      config,
      "--transport",
      "stdio",
    ],
    stderr: "pipe",
  });
  t.after(() => client.close());
  await client.connect(transport);
  const call = async (name, args, chat) => {
    const r = await client.callTool({
      name,
      arguments: args,
      ...(chat ? { _meta: { "dev.ma7.mcp/conversation": chat } } : {}),
    });
    assert.ok(!r.isError, r.content?.[0]?.text);
    return r.structuredContent;
  };
  const note = await call(
    "capture_note_tool",
    { title: "Portable", content: "one", request_id: "portable" },
    "a",
  );
  const changed = await call(
    "write_note_tool",
    { path: note.path, content: "two", expected_revision: note.revision },
    "a",
  );
  assert.equal(changed.saved, true);
  const blocked = await call(
    "write_note_tool",
    { path: note.path, content: "three", expected_revision: changed.revision },
    "b",
  );
  assert.equal(blocked.status, "approval_required");
  const oneShot = await call("write_note_tool", {
    path: note.path,
    content: "four",
    expected_revision: changed.revision,
  });
  assert.equal(oneShot.status, "approval_required");
  const approved = await call("approve_operation_tool", {
    approval_id: oneShot.approval_id,
    approve: true,
  });
  assert.equal(approved.saved, true);
  const again = await call("write_note_tool", {
    path: note.path,
    content: "five",
    expected_revision: approved.revision,
  });
  assert.equal(again.status, "approval_required");
});
