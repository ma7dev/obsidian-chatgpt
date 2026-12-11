import {
  INDEX_SCOPE,
  inDirectory,
  indexNotes,
  noteTags,
  obsidianUrl,
  tagMatches,
} from "./note-index.js";
import type { Vault } from "./vault.js";

const MAX_TAGS = 500;
const MAX_NOTES = 200;

/** Tag counts, or the notes carrying one tag (nested tags included). */
export async function tagIndex(
  vault: Vault,
  { tag, directory }: TagQuery = {},
) {
  const index = await indexNotes(vault);
  const counts = new Map<string, number>();
  const tagged: string[] = [];
  for (const note of index.notes.values()) {
    if (!inDirectory(note.path, directory)) continue;
    const tags = noteTags(note);
    if (tag) {
      if (tags.some((t) => tagMatches(t, tag))) tagged.push(note.path);
      continue;
    }
    for (const t of tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const base = {
    directory: directory ?? null,
    complete: index.complete,
    skipped: index.skipped.length,
    scope: INDEX_SCOPE + " Counts inline #tags and frontmatter tags.",
  };
  if (tag)
    return {
      ...base,
      tag: tag.replace(/^#/, "").toLowerCase(),
      total: tagged.length,
      notes: tagged.slice(0, MAX_NOTES).map((path) => ({
        path,
        url: obsidianUrl(vault, path),
      })),
      truncated: tagged.length > MAX_NOTES,
    };
  const sorted = [...counts].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  return {
    ...base,
    total: sorted.length,
    tags: sorted
      .slice(0, MAX_TAGS)
      .map(([name, notes]) => ({ tag: name, notes })),
    truncated: sorted.length > MAX_TAGS,
  };
}

interface TagQuery {
  tag?: string;
  directory?: string;
}
