import { lstat } from "node:fs/promises";
import path from "node:path";
import type { FileKind, Vault } from "./vault.js";

/** One page of sorted note paths. The cursor is the opaque last path of the previous page. */
export async function listNotes(
  vault: Vault,
  { directory = "", cursor, limit = 200, kind = "note" }: ListNotesInput,
) {
  let after = "";
  if (cursor) {
    after = Buffer.from(cursor, "base64url").toString("utf8");
    if (!after || Buffer.from(after).toString("base64url") !== cursor)
      throw Error("Invalid cursor; restart without one");
  }
  const notes = await vault.list(directory, FILE_KINDS[kind]);
  const start = after ? notes.findIndex((name) => name > after) : 0;
  const page = start < 0 ? [] : notes.slice(start, start + limit);
  const isComplete = start < 0 || start + limit >= notes.length;
  return {
    notes: page,
    total: notes.length,
    next_cursor: isComplete
      ? null
      : Buffer.from(page[page.length - 1]).toString("base64url"),
  };
}

/** Metadata only; never reads note bodies or follows symlinks. */
export async function vaultStats(vault: Vault) {
  const notes = await vault.list();
  const folders = new Map<string, number>();
  const largest: { path: string; bytes: number }[] = [];
  let bytes = 0,
    skipped = 0;
  for (const name of notes) {
    try {
      const stat = await lstat(await vault.resolve(name));
      if (!stat.isFile()) throw Error("Not a regular file");
      bytes += stat.size;
      const folder = path.posix.dirname(name);
      folders.set(folder, (folders.get(folder) ?? 0) + 1);
      largest.push({ path: name, bytes: stat.size });
      largest.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
      largest.length = Math.min(largest.length, 10);
    } catch {
      skipped++;
    }
  }
  return {
    notes: notes.length - skipped,
    bytes,
    skipped,
    complete: skipped === 0,
    folders: [...folders]
      .slice(0, 100)
      .map(([path, notes]) => ({ path, notes })),
    folders_truncated: folders.size > 100,
    largest,
    scope: "policy-visible Markdown files; not an atomic snapshot",
  };
}

export async function auditInboxNames(
  vault: Vault,
  ignoreNames = ["_index.md"],
) {
  const { directory, filename, timezone } = vault.settings.capture;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = filename.split(/(\{date\}|\{time\}|\{title\}|\{agent\})/);
  const pattern = new RegExp(
    "^" +
      parts
        .map((p) =>
          p === "{date}"
            ? "(\\d{4}-\\d{2}-\\d{2})"
            : p === "{time}"
              ? "([0-2]\\d[0-5]\\d)"
              : p === "{agent}"
                ? "([a-z][a-z0-9_-]{0,31})"
                : p === "{title}"
                  ? "(.+)"
                  : escape(p),
        )
        .join("") +
      "$",
  );
  const tokens = parts.filter((p) => /^\{/.test(p));
  const notes = (await vault.list()).filter(
    (n) =>
      n.startsWith(directory + "/") &&
      !ignoreNames.includes(path.posix.basename(n)),
  );
  const invalid = notes.filter((n) => {
    const match = pattern.exec(path.posix.basename(n));
    if (!match) return true;
    return tokens.some((token, i) => {
      const value = match[i + 1];
      if (token === "{time}") return Number(value.slice(0, 2)) > 23;
      if (token === "{title}") return !value.trim();
      if (token === "{agent}") return !/^[a-z][a-z0-9_-]{0,31}$/.test(value);
      const date = new Date(value + "T00:00:00Z");
      return (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
      );
    });
  });
  return {
    directory,
    filename,
    timezone,
    checked: notes.length,
    invalid_count: invalid.length,
    invalid: invalid.slice(0, 100),
    truncated: invalid.length > 100,
    ignored_names: ignoreNames,
  };
}

export const FILE_KINDS = {
  note: ".md",
  canvas: ".canvas",
  base: ".base",
} as const satisfies Record<string, FileKind>;

interface ListNotesInput {
  directory?: string;
  cursor?: string;
  limit?: number;
  kind?: keyof typeof FILE_KINDS;
}
