import { backlinks } from "../dist/metadata.js";
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault } from "../dist/vault.js";
import { parseSettings } from "../dist/settings.js";
import { vaultStats, auditInboxNames } from "../dist/inspection.js";
async function fixture(t, files, settings = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "inspection-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return new Vault(
    root,
    root + "-journal",
    {
      version: 1,
      read: ["*"],
      write: [],
      deny: ["Secret/"],
      deny_write_names: [],
    },
    parseSettings(settings),
  );
}
test("inspection respects policy, hidden files and symlinks", async (t) => {
  const v = await fixture(t, {
    "Target.md": "hello",
    "Link.md": "[[Target]]",
    "Secret/Hidden.md": "[[Target]]",
    ".hidden.md": "private",
  });
  await fs.symlink(
    path.join(v.root, "Secret/Hidden.md"),
    path.join(v.root, "Escape.md"),
  );
  const stats = await vaultStats(v);
  assert.equal(stats.notes, 2);
  assert.equal(stats.bytes, 15);
  assert.deepEqual((await backlinks(v, "Target.md")).backlinks, ["Link.md"]);
  await assert.rejects(backlinks(v, "Secret/Hidden.md"), /denied/);
  await assert.rejects(backlinks(v, "Missing.md"), /not found/);
});
test("backlinks resolve explicit and relative links, reject substrings and code, flag ambiguity", async (t) => {
  const v = await fixture(t, {
    "A/Target.md": "",
    "B/Target.md": "",
    "Wiki.md": "[[A/Target#Heading|display]]",
    "A/Relative.md": "[read](Target.md)",
    "B/Ambiguous.md": "[[Target]]",
    "Prose.md": "Target.md and [[TargetExtra]]",
    "Code.md": "```md\n[[A/Target]]\n```\n`[[A/Target]]`",
    "Encoded.md": "[read](A%2FTarget.md)",
  });
  const r = await backlinks(v, "A/Target.md");
  assert.deepEqual(r.backlinks, ["A/Relative.md", "Encoded.md", "Wiki.md"]);
  assert.equal(r.complete, true);
});
test("large notes are skipped explicitly; small vaults exceeding 32 notes are fully scanned", async (t) => {
  const files = { "Target.md": "", "Large.md": "x".repeat(1048577) };
  for (let i = 0; i < 60; i++) files[`Note${i}.md`] = "[[Target]]";
  const v = await fixture(t, files);
  const r = await backlinks(v, "Target.md");
  assert.equal(r.backlinks.length, 60);
  assert.equal(r.skipped, 1);
  assert.equal(r.complete, false);
});
test("inbox audit uses custom settings, nested folders and valid calendar/time values", async (t) => {
  const v = await fixture(
    t,
    {
      "Capture/2026-12-10 2359 Good.md": "",
      "Capture/sub/2026-02-30 1200 Bad.md": "",
      "Capture/2026-12-10 2460 Bad.md": "",
      "Capture/_index.md": "",
      "Elsewhere/Untitled.md": "",
    },
    { capture: { directory: "Capture" } },
  );
  const r = await auditInboxNames(v);
  assert.equal(r.checked, 3);
  assert.equal(r.invalid_count, 2);
  const custom = await fixture(
    t,
    { "Reading/Title.md": "", "Reading/_index.md": "" },
    { capture: { directory: "Reading", filename: "{title}.md" } },
  );
  assert.equal((await auditInboxNames(custom, [])).invalid_count, 0);
});
