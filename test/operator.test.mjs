import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { operator } from "../dist/operator.js";
import { Permissions } from "../dist/permissions.js";
import { Vault } from "../dist/vault.js";
import { parseSettings } from "../dist/settings.js";
import { health } from "../dist/health.js";
const hash = (s) => createHash("sha256").update(s).digest("hex");
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "operator-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const c = {
    vault: path.join(dir, "vault"),
    state: path.join(dir, "state"),
    policy: {
      version: 1,
      read: ["*"],
      write: ["*"],
      deny: [],
      deny_write_names: [],
      approval_mode: "chat",
      auto_create_directories: ["Inbox/"],
      grant_ttl_hours: 24,
      approval_ttl_minutes: 15,
    },
    settings: parseSettings({}),
  };
  await fs.mkdir(c.vault);
  return c;
}
test("Permission matrix: hard policy, token scopes, folder/note grants, missing chats and actions", async (t) => {
  const c = await fixture(t);
  let cases = 0;
  for (const hard of ["allow", "deny", "read-only"])
    for (const grant of ["none", "note", "folder", "other-chat"])
      for (const token of ["read", "read-write"])
        for (const action of ["create", "edit", "delete"]) {
          const policy = {
            ...c.policy,
            deny: hard === "deny" ? ["Projects/"] : [],
            write: hard === "read-only" ? [] : ["*"],
          };
          const s = new Permissions(
            path.join(c.state, "journal"),
            "owner",
            "chat",
            policy,
            () => Date.now(),
            c.settings,
          );
          s.db.prepare("DELETE FROM grants").run();
          if (grant === "note") s.grant("Projects/a.md", "note");
          if (grant === "folder") s.grant("Projects", "folder");
          if (grant === "other-chat") {
            const other = new Permissions(
              path.join(c.state, "journal"),
              "owner",
              "other",
              policy,
              () => Date.now(),
              c.settings,
            );
            other.grant("Projects", "folder");
            other.close();
          }
          s.close();
          const r = await operator(
            "permissions explain",
            {
              path: "Projects/a.md",
              action,
              actor: "owner",
              chat: "chat",
              "token-scope": token,
            },
            { ...c, policy },
          );
          assert.equal(
            r.allowed,
            hard === "allow" &&
              token === "read-write" &&
              action !== "delete" &&
              (grant === "folder" || (grant === "note" && action === "edit")),
            JSON.stringify({ hard, grant, token, action, r }),
          );
          cases++;
        }
  assert.equal(cases, 72);
  for (const name of ["../escape.md", ".private/a.md", "Projects/../a.md"])
    assert.equal(
      (
        await operator(
          "permissions explain",
          { path: name, action: "create", "token-scope": "read-write" },
          c,
        )
      ).allowed,
      false,
    );
  const automatic = await operator(
    "permissions explain",
    { path: "Inbox/a.md", action: "create", "token-scope": "read-write" },
    c,
  );
  assert.equal(automatic.reason, "automatic_create_directory");
});
test("Grant revocation and operation inspection/reconciliation preserve files and audit history", async (t) => {
  const c = await fixture(t),
    journal = path.join(c.state, "journal");
  const s = new Permissions(
    journal,
    "owner",
    "chat",
    c.policy,
    () => Date.now(),
    c.settings,
  );
  s.grant("Inbox/a.md", "note");
  const grant = (await operator("permissions list", {}, c))[0];
  await operator("permissions revoke", { id: String(grant.id) }, c);
  assert.equal(s.allowed({ action: "edit", path: "Inbox/a.md" }), false);
  const op = {
    tool: "write_note_tool",
    action: "edit",
    path: "Inbox/a.md",
    args: {
      path: "Inbox/a.md",
      content: "new",
      expected_revision: hash("old"),
    },
  };
  const pending = await s.execute(op, async () => {
    throw Error("must not execute");
  });
  s.db
    .prepare("UPDATE operations SET state='uncertain' WHERE id=?")
    .run(pending.approval_id);
  s.close();
  const vault = new Vault(c.vault, journal, c.policy, c.settings);
  await vault.write(op.path, "new", undefined, true);
  await assert.rejects(
    operator(
      "operations reconcile",
      { id: pending.approval_id, outcome: "applied" },
      c,
    ),
    /offline/,
  );
  await assert.rejects(
    operator(
      "operations reconcile",
      { id: pending.approval_id, outcome: "not-applied", offline: true },
      c,
    ),
    /Cannot verify/,
  );
  const result = await operator(
    "operations reconcile",
    { id: pending.approval_id, outcome: "applied", offline: true },
    c,
  );
  assert.equal(result.saved, true);
  const inspected = await operator(
    "operations inspect",
    { id: pending.approval_id },
    c,
  );
  assert.equal(inspected.state, "done");
  assert.equal(inspected.events.at(-1).event, "operator_reconciled_applied");
  assert.equal((await vault.readWhole(op.path)).content, "new");
});
test("Trash restoration never overwrites newer files and rejects corrupt recovery records", async (t) => {
  const c = await fixture(t),
    journal = path.join(c.state, "journal"),
    vault = new Vault(c.vault, journal, c.policy, c.settings);
  const r = await vault.write("Inbox/deleted.md", "keep me", undefined, true),
    id = "a".repeat(32);
  await vault.trash(r.path, r.revision, id);
  assert.equal((await operator("trash list", {}, c))[0].id, id);
  await assert.rejects(operator("trash restore", { id }, c), /offline/);
  await operator("trash restore", { id, offline: true }, c);
  assert.equal((await vault.readWhole(r.path)).content, "keep me");
  await assert.rejects(
    operator("trash restore", { id, offline: true }, c),
    /already exists/,
  );
  const record = path.join(journal, "trash", id + ".json");
  const data = JSON.parse(await fs.readFile(record, "utf8"));
  data.content = "tampered";
  await fs.writeFile(record, JSON.stringify(data));
  await assert.rejects(
    operator("trash restore", { id, offline: true }, c),
    /checksum/,
  );
});
test("Health distinguishes availability, stale Sync evidence and unverified delivery", async (t) => {
  const c = await fixture(t),
    journal = path.join(c.state, "journal"),
    file = path.join(c.state, "sync.json");
  await fs.mkdir(c.state, { recursive: true });
  let r = await health(c.vault, journal);
  assert.equal(r.status, "healthy");
  assert.equal(r.sync.status, "not_configured");
  await fs.writeFile(
    file,
    JSON.stringify({
      observed_at: new Date().toISOString(),
      process_running: true,
      last_activity_at: null,
    }),
  );
  r = await health(c.vault, journal, file);
  assert.equal(r.sync.status, "running");
  assert.equal(r.sync.delivery_verified, false);
  r = await health(c.vault, journal, file, Date.now() + 600000);
  assert.equal(r.sync.status, "stale");
  await fs.writeFile(file, "bad");
  assert.equal(
    (await health(c.vault, journal, file)).sync.status,
    "unavailable",
  );
  assert.equal(
    (await health(path.join(c.vault, "missing"), journal)).status,
    "attention_required",
  );
});

test("Future permission schemas are rejected before creating tables", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const c = await fixture(t);
  const journal = path.join(c.state, "journal");
  await fs.mkdir(journal, { recursive: true });
  const file = path.join(journal, "permissions.sqlite");
  let db = new DatabaseSync(file);
  db.exec("PRAGMA user_version=2");
  db.close();
  assert.throws(
    () => new Permissions(journal, "actor", "chat", c.policy),
    /newer/,
  );
  db = new DatabaseSync(file);
  assert.equal(
    db
      .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'")
      .get().n,
    0,
  );
  db.close();
});

test("Missing capture receipts cannot be reconciled as unapplied", async (t) => {
  const c = await fixture(t);
  const p = new Permissions(
    path.join(c.state, "journal"),
    "actor",
    "chat",
    c.policy,
    () => Date.now(),
    c.settings,
  );
  const op = {
    tool: "capture_note_tool",
    action: "create",
    path: "Elsewhere/capture.md",
    args: { title: "Test", content: "synthetic", request_id: "lost-receipt" },
  };
  const pending = await p.execute(op, async () =>
    assert.fail("must request approval"),
  );
  p.close();
  await assert.rejects(
    operator(
      "operations reconcile",
      { id: pending.approval_id, outcome: "not-applied", offline: true },
      c,
    ),
    /receipt is missing/,
  );
});
