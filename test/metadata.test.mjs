// Selected regression cases adapted from istefox/obsidian-mcp-connector; MIT attribution in NOTICE.md.
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault } from "../dist/vault.js";
import { noteMetadata, updateProperties, backlinks } from "../dist/metadata.js";
import { parseMetadata } from "../dist/upstream/parseMetadata.js";
import { createLinkRewriter } from "../dist/upstream/renameLinks.js";
import { createLinkResolver } from "../dist/upstream/linkResolution.js";
import {
  prepareRename,
  loadRename,
  validateRename,
  applyRename,
} from "../dist/rename.js";
import { Permissions } from "../dist/permissions.js";
import { createServer } from "../dist/factory.js";
import { operator } from "../dist/operator.js";
import { parseSettings } from "../dist/settings.js";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
const policy = {
  version: 1,
  read: ["*"],
  write: ["*"],
  deny: [],
  deny_write_names: ["AGENTS.md"],
  approval_mode: "chat",
  missing_chat_approval: "operation",
};
async function fixture(t, files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "metadata-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "vault");
  await fs.mkdir(root);
  const v = new Vault(root, path.join(dir, "journal"), policy);
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
  return v;
}
test("upstream resolution handles relative, suffix and deterministic ambiguous basenames", () => {
  const r = createLinkResolver([
    "Root.md",
    "notes/A.md",
    "other/A.md",
    "deep/notes/B.md",
  ]);
  assert.equal(r.resolve("./A", "notes/Source.md"), "notes/A.md");
  assert.equal(r.resolve("A", "other/Source.md"), "other/A.md");
  assert.equal(r.resolve("notes/B", "Root.md"), "deep/notes/B.md");
  assert.equal(r.resolve("../../../Root", "notes/Source.md"), null);
});
test("upstream rewrite preserves embeds, aliases, headings, encoded Markdown and code", () => {
  const r = createLinkRewriter(
    ["Notes/old.md", "A.md"],
    new Map([["Notes/old.md", "Notes/new.md"]]),
  );
  const before =
    "![[old#Topic|caption]]\n[text](Notes/old.md#Topic)\n`[[old]]`\n```md\n[[old]]\n```\n";
  assert.equal(
    r.rewrite(before, null, "A.md").content,
    "![[new#Topic|caption]]\n[text](Notes/new.md#Topic)\n`[[old]]`\n```md\n[[old]]\n```\n",
  );
});
test("properties preserve comments, BOM, CRLF and body, and reject malformed YAML and prototype keys", () => {
  const before =
    "\uFEFF---\r\n# keep me\r\na: 1 # comment\r\n---\r\n# Body\r\nexact\r\n";
  const after = updateProperties(before, { a: 2, b: ["x", "y"] }, []);
  assert.ok(after.startsWith("\uFEFF"));
  assert.match(after, /# keep me/);
  assert.match(after, /# comment/);
  assert.ok(after.endsWith("# Body\r\nexact\r\n"));
  assert.equal(updateProperties(before, { a: 1 }, []), before);
  assert.throws(
    () => updateProperties("---\nx: [\n---\nbody", { a: 2 }, []),
    /YAML/,
  );
  assert.throws(
    () => updateProperties("body", JSON.parse('{"__proto__":1}'), []),
    /Invalid property/,
  );
});
test("outline ignores fenced headings, pages metadata with revisions and long lines fail promptly", async (t) => {
  const v = await fixture(t, {
    "A.md": "---\na: 1\n---\n# Main\n```md\n# Hidden\n```\n## Child\n",
  });
  const r = await noteMetadata(v, "A.md", "outline");
  assert.deepEqual(
    r.items.map((x) => x.heading),
    ["Main", "Child"],
  );
  assert.deepEqual((await noteMetadata(v, "A.md", "properties")).items, [
    { key: "a", value: 1 },
  ]);
  await assert.rejects(noteMetadata(v, "A.md", "outline", 1), /Revision/);
  const now = performance.now();
  assert.throws(() => parseMetadata("x".repeat(1048576)), /8192/);
  assert.ok(performance.now() - now < 1000);
});
test("rename previews, repairs incoming/outgoing/frontmatter links and capture receipts, never overwrites", async (t) => {
  const v = await fixture(t, {
    "Notes/Old.md": "# Title\n[other](./Other.md)\n",
    "Notes/Other.md": "body",
    "Ref.md":
      '---\nrelated: "[[Notes/Old]]"\n---\n[[Notes/Old#Title|alias]]\n[old](Notes/Old.md)\n',
  });
  const rev = (await v.readWhole("Notes/Old.md")).revision;
  const preview = await prepareRename(
    v,
    "Notes/Old.md",
    "New",
    "Moved",
    rev,
    "alice",
    "chat",
  );
  assert.equal(
    await fs.readFile(path.join(v.root, "Notes/Old.md"), "utf8"),
    "# Title\n[other](./Other.md)\n",
  );
  await fs.mkdir(path.join(v.journal, "captures"), { recursive: true });
  await fs.writeFile(
    path.join(v.journal, "captures", "one.json"),
    JSON.stringify({ path: "Notes/Old.md", digest: "preserved" }),
  );
  await assert.rejects(loadRename(v, preview.plan_id, "bob", "chat"), /owner/);
  const plan = await loadRename(v, preview.plan_id, "alice", "chat");
  const result = await applyRename(v, plan);
  assert.equal(result.path, "Moved/New.md");
  assert.match((await v.readWhole("Ref.md")).content, /Moved\/New/);
  assert.match(
    (await v.readWhole("Moved/New.md")).content,
    /\.\.\/Notes\/Other.md/,
  );
  assert.equal(
    JSON.parse(
      await fs.readFile(path.join(v.journal, "captures", "one.json"), "utf8"),
    ).path,
    "Moved/New.md",
  );
  await assert.rejects(
    prepareRename(
      v,
      "Notes/Other.md",
      "New",
      "Moved",
      (await v.readWhole("Notes/Other.md")).revision,
      "alice",
      "chat",
    ),
    /already exists/,
  );
});
test("rename rejects stale plans and protected affected files before any mutation; grants never approve a rename", async (t) => {
  const v = await fixture(t, { "Old.md": "original", "Ref.md": "[[Old]]" });
  const rev = (await v.readWhole("Old.md")).revision;
  const preview = await prepareRename(
    v,
    "Old.md",
    "New",
    undefined,
    rev,
    "alice",
    "chat",
  );
  const plan = await loadRename(v, preview.plan_id, "alice", "chat");
  await fs.writeFile(path.join(v.root, "Ref.md"), "user edit");
  await assert.rejects(validateRename(v, plan), /changed/);
  assert.equal((await v.readWhole("Old.md")).content, "original");
  await fs.writeFile(path.join(v.root, "AGENTS.md"), "[[Old]]");
  await assert.rejects(
    prepareRename(v, "Old.md", "New", undefined, rev, "alice", "chat"),
    /denied/,
  );
  const permissions = new Permissions(v.journal, "alice", "chat", policy);
  try {
    permissions.grant("Old.md", "note");
    assert.equal(
      permissions.allowed({
        tool: "apply_rename_note_tool",
        args: {},
        action: "rename",
        path: "Old.md",
      }),
      false,
    );
  } finally {
    permissions.close();
  }
});
test("partial rename failure keeps original and recovery lock; subsequent writes stop", async (t) => {
  const v = await fixture(t, { "Old.md": "original", "Ref.md": "[[Old]]" });
  const rev = (await v.readWhole("Old.md")).revision;
  const preview = await prepareRename(
    v,
    "Old.md",
    "New",
    undefined,
    rev,
    "alice",
    "chat",
  );
  const plan = await loadRename(v, preview.plan_id, "alice", "chat");
  const read = v.readWhole.bind(v);
  v.readWhole = async (name) => {
    if (
      name === "Ref.md" &&
      (await fs.stat(path.join(v.root, "New.md")).then(
        () => true,
        () => false,
      ))
    )
      throw Error("injected concurrent edit");
    return read(name);
  };
  await assert.rejects(applyRename(v, plan), /injected/);
  assert.equal((await read("Old.md")).content, "original");
  assert.equal((await read("New.md")).content, "original");
  await fs.stat(path.join(v.journal, "write.lock"));
  await assert.rejects(
    v.write("Old.md", "overwrite", rev),
    /write\.lock is held/,
  );
});
test("real MCP property update and rename require exact approvals, and rename receipts replay", async (t) => {
  const v = await fixture(t, {
    "Old.md": "---\nstatus: draft\n---\n# Title\nbody",
    "Ref.md": "[[Old]]",
  });
  const policyFile = path.join(path.dirname(v.root), "policy.json");
  await fs.writeFile(policyFile, JSON.stringify(policy));
  const env = { ...process.env };
  process.env.VAULT_PATH = v.root;
  process.env.PLUGIN_JOURNAL_PATH = v.journal;
  process.env.POLICY_PATH = policyFile;
  delete process.env.SETTINGS_PATH;
  t.after(() => {
    process.env = env;
  });
  const server = createServer("alice", "chat");
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(() => client.close());
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, JSON.stringify(r));
    return JSON.parse(r.content[0].text);
  };
  let note = await call("read_note_tool", { path: "Old.md" });
  const pending = await call("update_note_properties_tool", {
    path: "Old.md",
    expected_revision: note.revision,
    set: { status: "growing" },
  });
  assert.equal(pending.status, "approval_required");
  await call("approve_operation_tool", {
    approval_id: pending.approval_id,
    approve: true,
  });
  note = await call("read_note_tool", { path: "Old.md" });
  assert.match(note.content, /status: growing/);
  const plan = await call("prepare_rename_note_tool", {
    path: "Old.md",
    title: "New",
    expected_revision: note.revision,
  });
  const args = { path: "Old.md", plan_id: plan.plan_id };
  const approval = await call("apply_rename_note_tool", args);
  assert.equal(approval.status, "approval_required");
  assert.deepEqual(approval.affected_paths, ["Old.md", "Ref.md"]);
  assert.equal(approval.confirmation_url, undefined);
  assert.equal(
    approval.terminal_command,
    `obsidian-mcp operations approve --id ${approval.approval_id}`,
  );
  const refused = await client.callTool({
    name: "approve_operation_tool",
    arguments: { approval_id: approval.approval_id, approve: true },
  });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /owner's own confirmation/);
  const confirmed = await operator(
    "operations approve",
    { id: approval.approval_id },
    {
      vault: v.root,
      state: path.dirname(v.journal),
      policy,
      settings: parseSettings({}),
    },
  );
  assert.equal(confirmed.decision, "confirm");
  assert.match(confirmed.summary, /Rename "Old.md" to "New.md"/);
  const result = await call("apply_rename_note_tool", args);
  assert.equal(result.path, "New.md");
  assert.equal((await call("apply_rename_note_tool", args)).replayed, true);
});
