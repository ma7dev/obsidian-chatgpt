import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadSettings, parseSettings } from "../dist/settings.js";
import { Vault } from "../dist/vault.js";
import { capture } from "../dist/capture.js";
import { loadPolicy } from "../dist/policy.js";

test("Independent YAML config controls directory, timezone, template and UTF-8 limits", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "settings-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "vault");
  await fs.mkdir(root);
  const file = path.join(dir, "settings.yaml");
  await fs.writeFile(
    file,
    `version: 1\ncapture:\n  directory: Captures/Reading\n  timezone: America/New_York\n  filename: '{title} - {date} {time}.md'\n  alternate_filename: '{date} {title}.md'\nlimits:\n  note_bytes: 32\n  read_page_bytes: 4\n`,
  );
  const settings = loadSettings(file, root);
  const v = new Vault(
    root,
    path.join(dir, "journal"),
    { version: 1, read: ["*"], write: ["*"], deny: [], deny_write_names: [] },
    settings,
  );
  const result = await capture(
    v,
    "Example",
    "🙂abcdef",
    "one",
    undefined,
    () => new Date("2026-12-08T10:00:00Z"),
  );
  assert.equal(result.path, "Captures/Reading/Example - 2026-12-08 0500.md");
  const page = await v.read(result.path);
  assert.equal(page.content, "🙂");
  assert.equal(page.next_offset, 4);
  await assert.rejects(
    v.write(result.path, "x".repeat(33), page.revision),
    /maximum is 32/,
  );
  assert.equal((await v.readWhole(result.path)).content, "🙂abcdef");
  assert.equal(
    (
      await capture(
        v,
        "Other",
        "ok",
        "two",
        "Notes",
        () => new Date("2026-12-08T10:00:00Z"),
      )
    ).path,
    "Notes/2026-12-08 Other.md",
  );
  for (const [directory, expected] of [
    ["Captures/Reading/hn", "Captures/Reading/hn/Nested - 2026-12-08 0500.md"],
    [
      "Captures/Reading/yt/deep",
      "Captures/Reading/yt/deep/Nested - 2026-12-08 0500.md",
    ],
    ["Captures/Reading-other", "Captures/Reading-other/2026-12-08 Nested.md"],
  ]) {
    const result = await capture(
      v,
      "Nested",
      "ok",
      "nested-" + directory.replaceAll("/", "-"),
      directory,
      () => new Date("2026-12-08T10:00:00Z"),
    );
    assert.equal(result.path, expected);
  }
  await fs.copyFile(file, path.join(root, "settings.yaml"));
  assert.throws(
    () => loadSettings(path.join(root, "settings.yaml"), root),
    /outside/,
  );
  assert.deepEqual(loadPolicy(undefined, root).write, []);
});
test("Settings reject unknown keys, invalid timezone, unsafe templates and invalid limits", () => {
  for (const value of [
    { unexpected: true },
    { capture: { directory: "Bad\u0000Folder" } },
    { capture: { filename: "{title}\n.md" } },
    { capture: { timezone: "not-a-zone" } },
    { capture: { directory: "../escape" } },
    { capture: { filename: "../{title}.md" } },
    { capture: { filename: "{unsupported}.md" } },
    { limits: { note_bytes: 1048577 } },
    { limits: { read_page_bytes: 3 } },
    { limits: { read_page_bytes: 16385 } },
  ])
    assert.throws(() => parseSettings(value));
  assert.equal(parseSettings({}).capture.directory, "Inbox");
  assert.equal(parseSettings({}).capture.timezone, "UTC");
});
