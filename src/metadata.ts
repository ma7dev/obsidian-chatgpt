import {
  parseMetadata,
  parseFrontmatterBlock,
} from "./upstream/parseMetadata.js";
import { editFrontmatter } from "./upstream/frontmatterEdit.js";
import { createLinkResolver } from "./upstream/linkResolution.js";
import type { Vault } from "./vault.js";

export async function noteMetadata(
  vault: Vault,
  name: string,
  kind: "outline" | "properties",
  offset = 0,
  expected?: string,
) {
  const note = await vault.readWhole(name);
  if ((offset > 0 && !expected) || (expected && note.revision !== expected))
    throw Error("Revision conflict: restart metadata at offset 0");
  let items: unknown[];
  if (kind === "outline")
    items = (parseMetadata(note.content).headings ?? []).map((h) => ({
      level: h.level,
      heading: h.heading.slice(0, 256),
      line: h.position.start.line + 1,
    }));
  else {
    const block = parseFrontmatterBlock(note.content);
    if (block?.data === null) throw Error("Invalid YAML frontmatter");
    items = Object.entries(block?.data ?? {}).map(([key, value]) => ({
      key,
      value,
    }));
  }
  if (offset > items.length) throw Error("Offset exceeds metadata count");
  const page: unknown[] = [];
  let bytes = 0;
  for (const item of items.slice(offset, offset + 100)) {
    const size = Buffer.byteLength(JSON.stringify(item));
    if (bytes + size > vault.settings.limits.read_page_bytes) break;
    page.push(item);
    bytes += size;
  }
  if (!page.length && offset < items.length)
    throw Error("Metadata entry exceeds page limit; use paginated note reads");
  const next = offset + page.length;
  return {
    path: name,
    revision: note.revision,
    items: page,
    total: items.length,
    next_offset: next < items.length ? next : null,
  };
}

export function updateProperties(
  content: string,
  set: Record<string, unknown>,
  remove: string[],
) {
  if (Object.keys(set).length > 32)
    throw Error("At most 32 properties per update");
  for (const key of [...Object.keys(set), ...remove]) {
    if (!key || ["__proto__", "constructor", "prototype"].includes(key))
      throw Error("Invalid property key");
    if (remove.includes(key) && Object.hasOwn(set, key))
      throw Error("Cannot set and remove the same property");
  }
  return editFrontmatter(content, (data) => {
    for (const key of remove) delete data[key];
    for (const [key, value] of Object.entries(set))
      Object.defineProperty(data, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
  });
}

export async function backlinks(vault: Vault, target: string) {
  await vault.resolve(target);
  const notes = await vault.list();
  if (!notes.includes(target)) throw Error("Target note not found");
  const resolver = createLinkResolver(notes),
    matches: string[] = [];
  let scanned = 0,
    skipped = 0,
    bytes = 0;
  for (const source of notes) {
    if (source === target) continue;
    if (
      matches.length >= 100 ||
      bytes + vault.settings.limits.note_bytes > 32 * 1024 * 1024
    )
      break;
    bytes += vault.settings.limits.note_bytes;
    try {
      const note = await vault.readWhole(source);
      bytes -=
        vault.settings.limits.note_bytes - Buffer.byteLength(note.content);
      const meta = parseMetadata(note.content);
      if (
        [
          ...(meta.links ?? []),
          ...(meta.embeds ?? []),
          ...(meta.frontmatterLinks ?? []),
        ].some((l) => resolver.resolve(l.link, source) === target)
      )
        matches.push(source);
      scanned++;
    } catch {
      skipped++;
    }
  }
  return {
    path: target,
    backlinks: matches,
    scanned,
    skipped,
    complete: skipped === 0 && scanned === notes.length - 1,
    scope:
      "Policy-visible Markdown only; upstream deterministic link resolution. Excludes reference-style Markdown links. 100 matches, 32 MiB scan budget. Oversized notes and lines over 8192 characters are skipped.",
  };
}
