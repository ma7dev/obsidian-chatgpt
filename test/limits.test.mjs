import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Vault } from "../dist/vault.js";
import { MAX_NOTE_BYTES, READ_PAGE_BYTES } from "../dist/limits.js";
import { capture } from "../dist/capture.js";
import { NotAppliedError } from "../dist/locks.js";
import { listNotes } from "../dist/inspection.js";
import { parseSettings } from "../dist/settings.js";
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "limits-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "vault");
  await fs.mkdir(root);
  return new Vault(root, path.join(dir, "journal"), {
    version: 1,
    read: ["*"],
    write: ["*"],
    deny: [],
    deny_write_names: [],
  });
}
test("Exactly 1 MiB is accepted; one byte over and invalid Unicode are rejected without mutation", async (t) => {
  const v = await fixture(t);
  await v.write("Limit.md", "a".repeat(MAX_NOTE_BYTES), undefined, true);
  const b = await v.read("Limit.md");
  assert.equal(b.bytes_returned, READ_PAGE_BYTES);
  assert.equal(b.total_bytes, MAX_NOTE_BYTES);
  await assert.rejects(
    v.write("Limit.md", "a".repeat(MAX_NOTE_BYTES + 1), b.revision),
    /1048577 UTF-8 bytes/,
  );
  assert.equal((await v.read("Limit.md")).revision, b.revision);
  await assert.rejects(
    v.write("Arabic.md", "ع".repeat(MAX_NOTE_BYTES / 2 + 1), undefined, true),
    /1048578 UTF-8 bytes/,
  );
  await assert.rejects(
    v.write("Invalid.md", "\ud800", undefined, true),
    /invalid Unicode/,
  );
});
test("Paged Arabic and emoji reads reconstruct exact UTF-8 and pin the full revision", async (t) => {
  const v = await fixture(t);
  const original = "a".repeat(16383) + "🙂مرحبا".repeat(9000);
  await fs.writeFile(path.join(v.root, "Unicode.md"), original);
  let page = await v.read("Unicode.md"),
    combined = page.content;
  const revision = page.revision;
  while (page.has_more) {
    assert.ok(Buffer.byteLength(page.content) <= READ_PAGE_BYTES);
    page = await v.read("Unicode.md", page.next_offset, revision);
    combined += page.content;
    assert.equal(page.revision, revision);
  }
  assert.equal(combined, original);
  assert.equal(page.next_offset, null);
  await assert.rejects(
    v.read("Unicode.md", 16384, revision),
    /UTF-8 character boundary/,
  );
  await assert.rejects(v.read("Unicode.md", 10), /expected_revision/);
  await fs.appendFile(path.join(v.root, "Unicode.md"), "changed");
  await assert.rejects(
    v.read("Unicode.md", 16383, revision),
    /Revision conflict/,
  );
});
test("Large legacy notes and very long lines remain searchable beyond 256 KiB and 1 MiB", async (t) => {
  const v = await fixture(t);
  await fs.writeFile(
    path.join(v.root, "Large.md"),
    "x".repeat(MAX_NOTE_BYTES + 16380) + "needle-end",
  );
  await v.write("Other.md", "needle-other", undefined, true);
  const r = await v.search("needle");
  assert.equal(r.complete, true);
  assert.deepEqual(
    r.matches.map((x) => x.path),
    ["Large.md", "Other.md"],
  );
  assert.equal(r.matches[0].match_offset, MAX_NOTE_BYTES + 16380);
  assert.ok(r.matches.every((x) => Buffer.byteLength(x.excerpt) <= 512));
  const p = await v.read("Large.md");
  assert.equal(p.has_more, true);
  assert.equal(p.bytes_returned, READ_PAGE_BYTES);
  assert.equal((await v.search("absent")).complete, true);
});
test("Empty files, literal punctuation, and result limits have explicit semantics", async (t) => {
  const v = await fixture(t);
  await fs.writeFile(path.join(v.root, "empty.md"), "");
  assert.equal((await v.read("empty.md")).next_offset, null);
  assert.equal((await v.search("empty")).matches.length, 1);
  await v.write("Literal.md", "[.*] needle", undefined, true);
  assert.equal((await v.search("[.*]")).matches.length, 1);
  await assert.rejects(v.search("   "));
  for (let n = 0; n < 51; n++)
    await fs.writeFile(
      path.join(v.root, `Note${String(n).padStart(2, "0")}.md`),
      "needle",
    );
  const r = await v.search("needle");
  assert.equal(r.matches.length, 50);
  assert.equal(r.complete, false);
  assert.equal(r.limit_reason, "result_limit");
});

test("Captures use server UTC time, deterministic collisions and idempotent receipts", async (t) => {
  const v = await fixture(t);
  const now = () => new Date("2026-12-08T10:00:00Z");
  const first = await capture(v, "Test", "one", "request-one", undefined, now);
  assert.equal(first.path, "Inbox/2026-12-08 1000 Test.md");
  const retry = await capture(
    v,
    "Test",
    "one",
    "request-one",
    undefined,
    () => new Date("2027-01-01"),
  );
  assert.equal(retry.path, first.path);
  assert.equal(retry.already_exists, true);
  await assert.rejects(
    capture(v, "Test", "different", "request-one", undefined, now),
    /different capture content/,
  );
  const second = await capture(v, "Test", "two", "request-two", undefined, now);
  assert.equal(second.path, "Inbox/2026-12-08 1000 Test (2).md");
  const explicit = await capture(
    v,
    "Other",
    "three",
    "request-three",
    "Projects",
    now,
  );
  assert.equal(explicit.path, "Projects/Other.md");
  assert.equal((await v.readWhole(first.path)).content, "one");
  await assert.rejects(
    capture(
      v,
      "Too large",
      "a".repeat(MAX_NOTE_BYTES + 1),
      "oversized",
      undefined,
      now,
    ),
  );
  assert.equal((await v.list()).length, 3);
});

test("UTF-8 BOM and mid-note BOM survive reads and guarded updates", async (t) => {
  const v = await fixture(t);
  const text = "\uFEFFheading\n" + "x".repeat(16372) + "\uFEFFtail";
  await v.write("Bom.md", text, undefined, true);
  let page = await v.read("Bom.md");
  assert.equal(page.revision, (await v.readWhole("Bom.md")).revision);
  let rebuilt = page.content;
  while (page.has_more) {
    page = await v.read("Bom.md", page.next_offset, page.revision);
    rebuilt += page.content;
  }
  assert.equal(rebuilt, text);
  await v.write("Bom.md", text + "!", page.revision);
  assert.equal((await v.readWhole("Bom.md")).content, text + "!");
});

test("A stale write lock refuses writes clearly and leaves capture retryable", async (t) => {
  const v = await fixture(t);
  const now = () => new Date("2026-12-08T10:00:00Z");
  await fs.mkdir(v.journal, { recursive: true });
  await fs.writeFile(path.join(v.journal, "write.lock"), "");
  await assert.rejects(
    capture(v, "Locked", "body", "request-locked", undefined, now),
    (e) =>
      e instanceof NotAppliedError &&
      /locks clear --name write\.lock/.test(e.message),
  );
  await assert.rejects(
    fs.access(path.join(v.root, "Inbox/2026-12-08 1000 Locked.md")),
  );
  await fs.rm(path.join(v.journal, "write.lock"));
  const saved = await capture(
    v,
    "Locked",
    "body",
    "request-locked",
    undefined,
    now,
  );
  assert.equal(saved.path, "Inbox/2026-12-08 1000 Locked.md");
  assert.equal(saved.already_exists, undefined);
});

test("Note listing filters by folder, pages with an opaque cursor and honors the note cap", async (t) => {
  const v = await fixture(t);
  for (const name of [
    "A.md",
    "Projects/One.md",
    "Projects/Two.md",
    "Projects/Sub/Three.md",
    "Other/Four.md",
  ]) {
    await fs.mkdir(path.dirname(path.join(v.root, name)), { recursive: true });
    await fs.writeFile(path.join(v.root, name), name);
  }
  const first = await listNotes(v, { directory: "Projects", limit: 2 });
  assert.deepEqual(first.notes, ["Projects/One.md", "Projects/Sub/Three.md"]);
  assert.equal(first.total, 3);
  const second = await listNotes(v, {
    directory: "Projects",
    limit: 2,
    cursor: first.next_cursor,
  });
  assert.deepEqual(second.notes, ["Projects/Two.md"]);
  assert.equal(second.next_cursor, null);
  assert.equal((await listNotes(v, {})).total, 5);
  assert.deepEqual((await listNotes(v, { directory: "Missing" })).notes, []);
  await assert.rejects(
    listNotes(v, { cursor: "not a cursor!" }),
    /Invalid cursor/,
  );
  for (const directory of ["../x", "/abs", ".obsidian", "a//b"])
    await assert.rejects(listNotes(v, { directory }), /Invalid directory/);
  const denied = new Vault(v.root, v.journal, {
    ...v.policy,
    deny: ["Projects/"],
  });
  await assert.rejects(
    listNotes(denied, { directory: "Projects/Sub" }),
    /denied/,
  );
  await fs.symlink(path.join(v.root, "Projects"), path.join(v.root, "Link"));
  await assert.rejects(listNotes(v, { directory: "Link" }), /Symlinks/);
  const capped = new Vault(
    v.root,
    v.journal,
    v.policy,
    parseSettings({ limits: { max_notes: 2 } }),
  );
  await assert.rejects(capped.list(), /limits\.max_notes/);
  assert.equal((await capped.list("Other")).length, 1);
});
