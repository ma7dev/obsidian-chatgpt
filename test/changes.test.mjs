import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Vault } from "../dist/vault.js";
import { Changes } from "../dist/changes.js";
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "approval-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "vault"));
  const vault = new Vault(path.join(dir, "vault"), path.join(dir, "journal"), {
    read: ["*"],
    write: ["*"],
    deny: [],
    deny_write_names: [],
    approve_existing: true,
  });
  await vault.write("Example.md", "Original", undefined, true);
  return { vault, c: new Changes(vault, "owner-token"), dir };
}
test("Proposals do not write; UI secret is absent from model fields; approvals bind identity and are single use", async (t) => {
  const { vault, c } = await fixture(t);
  const before = await vault.read("Example.md");
  const p = await c.propose("Example.md", "edit", before.revision, "New");
  assert.equal((await vault.read("Example.md")).content, "Original");
  assert.ok(
    !JSON.stringify([p.content, p.structuredContent]).includes(
      p._meta.approval.secret,
    ),
  );
  const { id, secret } = p._meta.approval;
  await assert.rejects(
    new Changes(vault, "other-token").resolve(id, secret, true),
  );
  await assert.rejects(c.resolve(id, "x".repeat(43), true));
  assert.equal((await c.resolve(id, secret, true)).saved, true);
  assert.equal((await vault.read("Example.md")).content, "New");
  await assert.rejects(c.resolve(id, secret, true));
});
test("Reject, stale revision, and expired approvals cannot change a note", async (t) => {
  const { vault, c } = await fixture(t);
  const b = await vault.read("Example.md");
  const reject = await c.propose("Example.md", "edit", b.revision, "Rejected");
  await c.resolve(
    reject._meta.approval.id,
    reject._meta.approval.secret,
    false,
  );
  assert.equal((await vault.read("Example.md")).content, "Original");
  const stale = await c.propose("Example.md", "edit", b.revision, "Stale");
  await vault.write("Example.md", "External edit", b.revision);
  await assert.rejects(
    c.resolve(stale._meta.approval.id, stale._meta.approval.secret, true),
    /Revision conflict/,
  );
  const current = await vault.read("Example.md");
  const expired = await c.propose(
    "Example.md",
    "edit",
    current.revision,
    "Expired",
  );
  const file = path.join(c.dir, expired._meta.approval.id + ".json");
  const record = JSON.parse(await fs.readFile(file));
  record.expires = 0;
  await fs.writeFile(file, JSON.stringify(record));
  await assert.rejects(
    c.resolve(expired._meta.approval.id, expired._meta.approval.secret, true),
    /expired/,
  );
  assert.equal((await vault.read("Example.md")).content, "External edit");
});
test("Deletion requires approval and retains original content and path in recovery storage", async (t) => {
  const { vault, c, dir } = await fixture(t);
  const b = await vault.read("Example.md");
  const p = await c.propose("Example.md", "delete", b.revision);
  assert.equal((await vault.read("Example.md")).content, "Original");
  const { id, secret } = p._meta.approval;
  await c.resolve(id, secret, true);
  await assert.rejects(vault.read("Example.md"), { code: "ENOENT" });
  const backup = JSON.parse(
    await fs.readFile(path.join(dir, "journal", "trash", id + ".json")),
  );
  assert.equal(backup.content, "Original");
  assert.equal(backup.path, "Example.md");
});
test("MCP routes all operation-approval edit tools through approval, but creates remain immediate", async (t) => {
  const { vault, dir } = await fixture(t);
  const { startMcp } = await import("./fixtures/https-mcp.mjs");
  const policy = path.join(dir, "policy.yaml");
  await fs.writeFile(policy,
    'version: 1\nread: ["*"]\nwrite: ["*"]\ndeny: []\ndeny_write_names: []\napprove_existing: true\n',
  );
  const { sign, rpc } = await startMcp(t, dir, {
    VAULT_PATH: vault.root,
    PLUGIN_JOURNAL_PATH: vault.journal,
    POLICY_PATH: policy,
  });
  const token = await sign(), ro = await sign({ scope: "obsidian.read" });
  const call = async (name, args, key = token) =>
    (await rpc(key, "tools/call", { name, arguments: args })).json().result;
  const before = await vault.read("Example.md");
  for (const [name, args] of [
    ["write_note_tool", { content: "replace" }],
    ["append_to_note_tool", { content: "append" }],
    ["patch_note_text_tool", { find: "Original", replace: "patch" }],
    ["delete_note_tool", {}],
  ]) {
    const p = await call(name, {
      path: "Example.md",
      expected_revision: before.revision,
      ...args,
    });
    assert.equal(p.structuredContent.status, "pending_approval");
    assert.equal((await vault.read("Example.md")).content, "Original");
    const proof = p._meta.approval;
    assert.equal(
      (await call("resolve_change_tool", { ...proof, approve: true }, ro))
        .isError,
      true,
    );
    await call("resolve_change_tool", { ...proof, approve: false });
  }
  const created = await call("capture_note_tool", {
    title: "New",
    content: "New",
    request_id: "approval-create",
  });
  assert.equal(created.isError, undefined);
  assert.equal(
    (await vault.read(JSON.parse(created.content[0].text).path)).content,
    "New",
  );
});
