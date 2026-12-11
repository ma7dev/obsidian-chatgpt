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
test("CLI stdio deletes need owner confirmation by elicitation form or terminal", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "obsidian-owner-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const vault = path.join(dir, "vault"),
    config = path.join(dir, "config.yaml");
  await fs.mkdir(path.join(vault, "Inbox"), { recursive: true });
  for (const name of ["A", "B", "C", "D", "E"])
    await fs.writeFile(path.join(vault, "Inbox", `${name}.md`), name);
  execFileSync(
    process.execPath,
    ["dist/cli.js", "init", "--vault", vault, "--config", config, "--write"],
    { stdio: "pipe" },
  );
  const c = parse(await fs.readFile(config, "utf8"));
  c.policy.missing_chat_approval = "operation";
  await fs.writeFile(config, stringify(c));
  const connect = async (capabilities, era = "modern") => {
    const client = new Client(
      { name: "owner-client", version: "1" },
      {
        capabilities,
        ...(era === "modern" && {
          versionNegotiation: { mode: { pin: "2026-07-28" } },
        }),
      },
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
    return { client, connected: client.connect(transport) };
  };
  const remove = async (client, name) => {
    const read = await client.callTool({
      name: "read_note_tool",
      arguments: { path: `Inbox/${name}.md` },
    });
    return client.callTool({
      name: "delete_note_tool",
      arguments: {
        path: `Inbox/${name}.md`,
        expected_revision: read.structuredContent.revision,
      },
    });
  };
  const exists = (name) =>
    fs.stat(path.join(vault, "Inbox", `${name}.md`)).then(
      () => true,
      () => false,
    );
  const prompts = [];
  let answer;
  const form = await connect({ elicitation: { form: {} } });
  form.client.setRequestHandler("elicitation/create", async (request) => {
    prompts.push(request.params.message);
    return answer;
  });
  await form.connected;
  answer = { action: "accept", content: { confirm: true } };
  assert.equal(
    (await remove(form.client, "A")).structuredContent.deleted,
    true,
  );
  assert.match(prompts[0], /Delete "Inbox\/A\.md"\?/);
  assert.equal(await exists("A"), false);
  answer = { action: "decline" };
  assert.equal(
    (await remove(form.client, "B")).structuredContent.status,
    "declined",
  );
  assert.equal(await exists("B"), true);
  answer = { action: "accept", content: { confirm: true } };
  assert.equal(
    (await remove(form.client, "B")).structuredContent.deleted,
    true,
  );
  answer = { action: "accept", content: { confirm: false } };
  const unchecked = (await remove(form.client, "C")).structuredContent;
  assert.equal(unchecked.status, "declined");
  execFileSync(process.execPath, [
    "dist/cli.js",
    "operations",
    "approve",
    "--id",
    unchecked.approval_id,
    "--reject",
    "--config",
    config,
  ]);
  answer = { action: "accept", content: { confirm: true } };
  const again = await remove(form.client, "C");
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /rejected/);
  answer = { action: "cancel" };
  const cancelled = (await remove(form.client, "D")).structuredContent;
  assert.equal(cancelled.status, "approval_required");
  assert.equal(cancelled.confirmation_url, undefined);
  assert.equal(await exists("B"), false);
  assert.equal(await exists("C"), true);
  assert.equal(await exists("D"), true);
  const plain = await connect({});
  await plain.connected;
  const pending = (await remove(plain.client, "E")).structuredContent;
  assert.equal(pending.status, "approval_required");
  const refused = await plain.client.callTool({
    name: "approve_operation_tool",
    arguments: { approval_id: pending.approval_id, approve: true },
  });
  assert.equal(refused.isError, true);
  const approved = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "dist/cli.js",
        "operations",
        "approve",
        "--id",
        pending.approval_id,
        "--config",
        config,
      ],
      { encoding: "utf8" },
    ),
  );
  assert.equal(approved.decision, "confirm");
  assert.equal(await exists("E"), true);
  assert.equal(
    (await remove(plain.client, "E")).structuredContent.deleted,
    true,
  );
  assert.equal(await exists("E"), false);
  await fs.writeFile(path.join(vault, "Inbox", "F.md"), "F");
  const legacyForm = await connect({ elicitation: {} }, "legacy");
  legacyForm.client.setRequestHandler("elicitation/create", async (request) => {
    prompts.push(request.params.message);
    return answer;
  });
  await legacyForm.connected;
  answer = { action: "cancel" };
  const legacyCancelled = (await remove(legacyForm.client, "F"))
    .structuredContent;
  assert.equal(legacyCancelled.status, "approval_required");
  answer = { action: "accept", content: { confirm: true } };
  assert.equal(
    (await remove(legacyForm.client, "F")).structuredContent.deleted,
    true,
  );
  assert.match(prompts.at(-1), /Delete "Inbox\/F\.md"\?/);
  assert.equal(await exists("F"), false);
  c.policy.owner_confirmation_form = false;
  await fs.writeFile(config, stringify(c));
  const formOff = await connect({ elicitation: { form: {} } });
  formOff.client.setRequestHandler("elicitation/create", async (request) => {
    prompts.push(request.params.message);
    return { action: "accept", content: { confirm: true } };
  });
  await formOff.connected;
  const asked = prompts.length;
  const noForm = (await remove(formOff.client, "D")).structuredContent;
  assert.equal(noForm.status, "approval_required");
  assert.equal(prompts.length, asked);
  assert.equal(await exists("D"), true);
});
