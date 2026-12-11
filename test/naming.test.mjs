import test from "node:test";
import assert from "node:assert/strict";
import {
  captureTimestamp,
  captureTitle,
  captureFilename,
} from "../dist/naming.js";
test("Capture timestamps use Riyadh, Latin digits and 24-hour HHmm across date boundaries", () => {
  assert.equal(
    captureTimestamp(new Date("2026-12-08T10:00:00Z"), "Asia/Riyadh"),
    "2026-12-08 1300",
  );
  assert.equal(
    captureTimestamp(new Date("2026-12-31T21:00:00Z"), "Asia/Riyadh"),
    "2027-01-01 0000",
  );
  assert.equal(
    captureFilename(
      "Reading Notes",
      new Date("2026-12-08T10:00:00Z"),
      2,
      "Asia/Riyadh",
    ),
    "2026-12-08 1300 Reading Notes (2).md",
  );
  assert.throws(() => captureTimestamp(new Date("invalid")));
});
test("Capture titles normalize predictably and reject unsafe or oversized names", () => {
  assert.equal(captureTitle("  My   notes  "), "My notes");
  assert.equal(captureTitle("Cafe\u0301"), "Café");
  assert.equal(captureTitle("ملاحظات القراءة"), "ملاحظات القراءة");
  for (const bad of [
    "../escape",
    "folder/note",
    "note.md",
    "hidden\u202Etext",
    "x".repeat(181),
    "",
    "note.",
  ])
    assert.throws(() => captureTitle(bad));
});
test("Capture filenames can stamp a configured agent label", () => {
  assert.equal(
    captureFilename(
      "Vault plan",
      new Date("2026-12-08T10:00:00Z"),
      1,
      "Asia/Riyadh",
      "{date} {time} ({agent}) {title}.md",
      "chatgpt",
    ),
    "2026-12-08 1300 (chatgpt) Vault plan.md",
  );
  assert.throws(() =>
    captureFilename(
      "Vault plan",
      new Date("2026-12-08T10:00:00Z"),
      1,
      "UTC",
      "{date} {time} ({agent}) {title}.md",
    ),
  );
});
import { captureAgent, parseSettings } from "../dist/settings.js";
test("OAuth client ids map to their own agent tags on a shared vault", () => {
  const settings = parseSettings({
    capture: {
      directory: "00 inbox",
      filename: "{date} {time} ({agent}) {title}.md",
      alternate_filename: "({agent}) {title}.md",
      agents: {
        "gemini-obsidian-trial": "gemini",
        "chatgpt-obsidian": "chatgpt",
      },
    },
  });
  assert.equal(captureAgent(settings, "chatgpt-obsidian"), "chatgpt");
  assert.equal(captureAgent(settings, "gemini-obsidian-trial"), "gemini");
  assert.equal(captureAgent(settings, "unknown-client"), undefined);
  assert.equal(captureAgent(settings), undefined);
});
