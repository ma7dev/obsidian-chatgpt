import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Permissions } from "../dist/permissions.js";
import { NotAppliedError } from "../dist/locks.js";
import {
  findPendingOwnerOperation,
  recordOwnerDecision,
} from "../dist/owner-confirmation.js";
const policy = {
  version: 1,
  read: ["*"],
  write: ["*"],
  deny: [],
  deny_write_names: [],
  approval_mode: "chat",
  auto_create_directories: ["Inbox/"],
  grant_ttl_hours: 1,
  approval_ttl_minutes: 1,
};
const op = (action, name = "Inbox/a.md", args = {}) => ({
  tool: action,
  args,
  action,
  path: name,
});
test("SQLite persists note grants, isolates chats/users, expires grants and invalidates policy changes", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = 1000;
  let s = new Permissions(dir, "alice", "one", policy, () => now);
  await s.execute(op("create"), async () => ({
    saved: true,
    path: "Inbox/a.md",
  }));
  s.close();
  for (const [actor, chat, expected] of [
    ["alice", "one", true],
    ["alice", "two", false],
    ["bob", "one", false],
    ["alice", undefined, false],
  ]) {
    s = new Permissions(dir, actor, chat, policy, () => now);
    assert.equal(s.allowed(op("edit")), expected);
    assert.equal(s.allowed(op("delete")), false);
    s.close();
  }
  s = new Permissions(
    dir,
    "alice",
    "one",
    { ...policy, deny: ["Inbox/"] },
    () => now,
  );
  assert.equal(s.allowed(op("edit")), false);
  s.close();
  now += 3600001;
  s = new Permissions(dir, "alice", "one", policy, () => now);
  assert.equal(s.allowed(op("edit")), false);
  s.close();
});
test("Exact approvals, folder grants, rejection, expiry, receipts and uncertain outcomes", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = 1000;
  const s = new Permissions(dir, "a", "chat", policy, () => now);
  t.after(() => s.close());
  let writes = 0;
  const run = async () => {
    writes++;
    return { saved: true, path: "Other/a.md" };
  };
  const edit = op("edit", "Other/a.md", { revision: "v1", content: "new" });
  const pending = await s.execute(edit, run);
  assert.equal(writes, 0);
  assert.equal(pending.status, "approval_required");
  assert.deepEqual(s.approval(pending.approval_id, true), edit);
  await s.execute(edit, run, pending.approval_id);
  await s.execute(edit, run);
  assert.equal(writes, 1);
  assert.throws(() => s.approval(pending.approval_id, true));
  const del = op("delete", "Other/a.md", { revision: "v2" });
  const d = await s.execute(del, run);
  assert.equal(d.status, "approval_required");
  s.approval(d.approval_id, false);
  await assert.rejects(s.execute(del, run));
  const folder = op("folder", "Other");
  const f = await s.execute(folder, async () => ({ granted: true }));
  await s.execute(folder, async () => ({ granted: true }), f.approval_id);
  assert.equal(s.allowed(op("create", "Other/new.md")), true);
  assert.equal(s.allowed(op("edit", "OtherElse/new.md")), false);
  assert.equal(s.allowed(op("delete", "Other/new.md")), false);
  const expired = await s.execute(op("delete", "Other/b.md"), run);
  now += 60001;
  assert.throws(() => s.approval(expired.approval_id, true));
  const broken = op("create", "Inbox/broken.md");
  await assert.rejects(
    s.execute(broken, async () => {
      throw Error("crash");
    }),
  );
  await assert.rejects(s.execute(broken, run), /reconciliation/);
});
test("Expired and not-applied operations reopen only with a fresh approval", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = 1000;
  const s = new Permissions(dir, "a", "chat", policy, () => now);
  t.after(() => s.close());
  let writes = 0;
  const run = async () => {
    writes++;
    return { saved: true, path: "Other/a.md" };
  };
  const edit = op("edit", "Other/a.md", { revision: "v1", content: "new" });
  const first = await s.execute(edit, run);
  now += 60001;
  assert.throws(() => s.approval(first.approval_id, true), /expired/);
  await assert.rejects(s.execute(edit, run, first.approval_id), /expired/);
  assert.equal(writes, 0);
  const reopened = await s.execute(edit, run);
  assert.equal(reopened.status, "approval_required");
  s.approval(reopened.approval_id, true);
  await assert.rejects(
    s.execute(
      edit,
      async () => {
        throw new NotAppliedError("write.lock is held");
      },
      reopened.approval_id,
    ),
    /write.lock/,
  );
  assert.equal(
    s.db
      .prepare("SELECT state FROM operations WHERE id=?")
      .get(reopened.approval_id).state,
    "not_applied",
  );
  assert.throws(() => s.approval(reopened.approval_id, true), /Invalid/);
  const retry = await s.execute(edit, run);
  assert.equal(retry.status, "approval_required");
  assert.equal(writes, 0);
  s.approval(retry.approval_id, true);
  await s.execute(edit, run, retry.approval_id);
  assert.equal(writes, 1);
  const del = op("delete", "Other/a.md", { revision: "v2" });
  s.approval((await s.execute(del, run)).approval_id, false);
  await assert.rejects(s.execute(del, run), /rejected/);
});
test("Deletes and renames run only after a fresh owner confirmation, never a reported chat approval", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = Date.now();
  const s = new Permissions(dir, "a", "chat", policy, () => now);
  t.after(() => s.close());
  let writes = 0;
  const run = async () => ({ saved: true, path: "Other/a.md", n: ++writes });
  const del = op("delete", "Other/a.md", { revision: "v1" });
  const pending = await s.execute(del, run);
  assert.equal(pending.status, "approval_required");
  assert.match(pending.message, /Only the owner/);
  assert.throws(() => s.approval(pending.approval_id, true), /owner's own/);
  await assert.rejects(
    s.execute(del, run, pending.approval_id),
    /owner's own confirmation/,
  );
  assert.equal(writes, 0);
  assert.equal(findPendingOwnerOperation(dir, "f".repeat(64), now), undefined);
  assert.throws(
    () => recordOwnerDecision(dir, "f".repeat(64), "confirm", "terminal", now),
    /No pending/,
  );
  const edit = op("edit", "Other/a.md", { revision: "v1" });
  const editPending = await s.execute(edit, run);
  assert.equal(
    findPendingOwnerOperation(dir, editPending.approval_id, now),
    undefined,
  );
  assert.throws(
    () =>
      recordOwnerDecision(dir, editPending.approval_id, "confirm", "web", now),
    /No pending/,
  );
  recordOwnerDecision(dir, pending.approval_id, "confirm", "terminal", now);
  assert.equal((await s.execute(del, run)).n, 1);
  assert.equal((await s.execute(del, run)).n, 1);
  assert.equal(writes, 1);
  const stale = op("rename", "Other/b.md", { destination: "Other/c.md" });
  const renamePending = await s.execute(stale, run);
  assert.equal(
    findPendingOwnerOperation(dir, renamePending.approval_id, now).destination,
    "Other/c.md",
  );
  recordOwnerDecision(dir, renamePending.approval_id, "confirm", "web", now);
  now += 60001;
  const reopened = await s.execute(stale, run);
  assert.equal(reopened.status, "approval_required");
  assert.equal(writes, 1);
  recordOwnerDecision(dir, reopened.approval_id, "reject", "web", now);
  await assert.rejects(s.execute(stale, run), /rejected/);
});
test("Missing chat identity fails closed and concurrent execution is claimed once", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const missing = new Permissions(dir, "a", undefined, policy);
  await assert.rejects(
    missing.execute(op("edit"), async () => ({ saved: true })),
    /Chat identity/,
  );
  missing.close();
  const s = new Permissions(dir, "a", "one", policy),
    other = new Permissions(dir, "a", "one", policy);
  t.after(() => {
    s.close();
    other.close();
  });
  let finish;
  const waiting = new Promise((r) => (finish = r));
  const first = s.execute(op("create"), async () => {
    await waiting;
    return { saved: true, path: "Inbox/a.md" };
  });
  await assert.rejects(
    other.execute(op("create"), async () => ({ saved: true })),
    /reconciliation/,
  );
  finish();
  await first;
});

test("Opt-in operation approvals work without chat identity and never retain grants", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "portable-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const p = { ...policy, missing_chat_approval: "operation" };
  const state = new Permissions(dir, "client-a", undefined, p);
  t.after(() => state.close());
  const change = op("edit", "Inbox/a.md", { expected_revision: "one" });
  let writes = 0;
  const run = async () => ({
    saved: true,
    path: change.path,
    revision: String(++writes),
  });
  const pending = await state.execute(change, run);
  assert.equal(pending.status, "approval_required");
  assert.equal(writes, 0);
  const other = new Permissions(dir, "client-b", undefined, p);
  assert.throws(() => other.approval(pending.approval_id, true), /Invalid/);
  other.close();
  const approved = state.approval(pending.approval_id, true);
  await state.execute(approved, run, pending.approval_id);
  assert.equal(writes, 1);
  assert.equal(state.db.prepare("SELECT count(*) AS n FROM grants").get().n, 0);
  assert.equal(
    (
      await state.execute(
        op("edit", "Inbox/a.md", { expected_revision: "two" }),
        run,
      )
    ).status,
    "approval_required",
  );
  await assert.rejects(
    state.execute(op("folder", "Inbox"), run),
    /conversation identity/,
  );
});
test("An agent can edit its own tagged inbox notes and cannot edit another agent's", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = {
    capture: {
      directory: "00 inbox",
      agent: "chatgpt",
      filename: "{date} {time} ({agent}) {title}.md",
      alternate_filename: "({agent}) {title}.md",
      timezone: "UTC",
    },
  };
  const s = new Permissions(
    dir,
    "alice",
    "chat-a",
    { ...policy, auto_create_directories: ["00 inbox/"] },
    () => 1000,
    settings,
  );
  t.after(() => s.close());
  assert.equal(
    s.decision(op("edit", "00 inbox/2026-12-11 1300 (chatgpt) Plan.md")).reason,
    "agent_owned_note",
  );
  assert.equal(
    s.decision(op("edit", "00 inbox/2026-12-11 1300 (gemini) Plan.md")).reason,
    "other_agent_note",
  );
  assert.equal(
    s.decision(op("create", "00 inbox/2026-12-11 1300 (chatgpt) New.md"))
      .reason,
    "automatic_create_directory",
  );
  assert.equal(
    s.decision(op("create", "00 inbox/untagged.md")).reason,
    "other_agent_note",
  );
  // Folder grants still cannot rewrite another agent's note.
  const folder = op("folder", "00 inbox");
  const pending = await s.execute(folder, async () => ({ granted: true }));
  await s.execute(folder, async () => ({ granted: true }), pending.approval_id);
  assert.equal(
    s.decision(op("edit", "00 inbox/2026-12-11 1300 (gemini) Plan.md")).reason,
    "other_agent_note",
  );
});
