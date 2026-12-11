import { lstat } from "node:fs/promises";
import path from "node:path";
import type { CachedMetadata } from "obsidian";
import { parseMetadata } from "./upstream/parseMetadata.js";
import {
  createLinkResolver,
  memoizeByFolder,
  type LinkResolver,
} from "./upstream/linkResolution.js";
import type { Vault } from "./vault.js";
import { scanCacheOn } from "./features.js";

export const SCAN_BYTE_BUDGET = 32 * 1024 * 1024;

/**
 * Parsed notes from the last scan per vault and policy. An entry is reused
 * only while the file's size, change times and inode are unchanged; notes
 * outside the current policy are never looked up.
 */
const CACHE = new Map<string, Map<string, CachedNote>>();
const MAX_CACHED_VAULTS = 4;

export const INDEX_SCOPE =
  "Policy-visible Markdown only. Links to notes outside the read policy count as unresolved. 32 MiB scan budget; oversized notes and lines over 8192 characters are skipped.";

/**
 * One parsed pass over every policy-visible note. Graph, tag, task and ranked
 * search tools share it, so each call reads the vault at most once.
 */
export async function indexNotes(vault: Vault): Promise<NoteIndex> {
  const paths = await vault.list();
  const resolver = memoizeByFolder(createLinkResolver(paths));
  const notes = new Map<string, IndexedNote>();
  const skipped: string[] = [];
  const key = JSON.stringify([
    vault.root,
    vault.policy,
    vault.settings.limits.note_bytes,
  ]);
  const isCached = scanCacheOn(vault.settings);
  if (!isCached) CACHE.delete(key);
  const previous = CACHE.get(key) ?? new Map<string, CachedNote>();
  const current = new Map<string, CachedNote>();
  let bytes = 0,
    isTruncated = false;
  for (const name of paths) {
    if (bytes >= SCAN_BYTE_BUDGET) {
      isTruncated = true;
      break;
    }
    try {
      const stat = await lstat(await vault.resolve(name));
      const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
      let entry = previous.get(name);
      if (entry?.stamp !== stamp) {
        const note = await vault.readWhole(name);
        entry = {
          stamp,
          note: {
            path: name,
            content: note.content,
            revision: note.revision,
            meta: parseMetadata(note.content),
            mtime: stat.mtimeMs,
          },
        };
      }
      bytes += Buffer.byteLength(entry.note.content);
      current.set(name, entry);
      notes.set(name, entry.note);
    } catch {
      skipped.push(name);
    }
  }
  CACHE.delete(key);
  if (isCached) CACHE.set(key, current);
  while (CACHE.size > MAX_CACHED_VAULTS)
    CACHE.delete(CACHE.keys().next().value!);
  return {
    paths,
    notes,
    resolver,
    skipped,
    complete: !isTruncated && skipped.length === 0,
  };
}

/** Every link, embed and frontmatter link in a note, resolved against visible notes. */
export function noteLinks(index: NoteIndex, note: IndexedNote) {
  const result: NoteLink[] = [];
  const { links = [], embeds = [], frontmatterLinks = [] } = note.meta;
  for (const [kind, items] of [
    ["link", links],
    ["embed", embeds],
    ["property", frontmatterLinks],
  ] as const)
    for (const item of items) {
      result.push({
        kind,
        link: item.link,
        target: index.resolver.resolve(item.link, note.path),
        isAttachment: isAttachmentLink(item.link),
      });
    }
  return result;
}

/** Outgoing edges between visible notes: source → distinct targets, excluding itself. */
export function linkGraph(index: NoteIndex) {
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  for (const name of index.notes.keys()) {
    outgoing.set(name, new Set());
    incoming.set(name, new Set());
  }
  for (const note of index.notes.values())
    for (const link of noteLinks(index, note)) {
      if (!link.target || link.target === note.path) continue;
      outgoing.get(note.path)!.add(link.target);
      incoming.get(link.target)?.add(note.path);
    }
  return { outgoing, incoming };
}

/** `obsidian://open` link that opens the note in the Obsidian app. */
export function obsidianUrl(vault: Vault, name: string) {
  const vaultName =
    vault.settings.obsidian?.vault_name ?? path.basename(vault.root);
  return `obsidian://open?vault=${encodeURIComponent(
    vaultName,
  )}&file=${encodeURIComponent(name.replace(/\.md$/, ""))}`;
}

/** Frontmatter `aliases`/`alias`, as strings. */
export function noteAliases(note: IndexedNote) {
  const data = note.meta.frontmatter ?? {};
  return toStrings(data.aliases ?? data.alias);
}

/** Inline and frontmatter tags, lowercased, without `#`. */
export function noteTags(note: IndexedNote) {
  const data = note.meta.frontmatter ?? {};
  const tags = new Set<string>();
  for (const tag of note.meta.tags ?? [])
    tags.add(tag.tag.replace(/^#/, "").toLowerCase());
  for (const tag of toStrings(data.tags ?? data.tag))
    for (const part of tag.split(/[\s,]+/)) {
      const clean = part.replace(/^#/, "").trim().toLowerCase();
      if (clean) tags.add(clean);
    }
  return [...tags];
}

/** True when `tag` is `wanted` or nested below it, like Obsidian's tag search. */
export function tagMatches(tag: string, wanted: string) {
  const clean = wanted.replace(/^#/, "").toLowerCase();
  return tag === clean || tag.startsWith(clean + "/");
}

export function inDirectory(name: string, directory?: string) {
  if (!directory) return true;
  const clean = directory.replace(/\/$/, "");
  return name.startsWith(clean + "/");
}

function toStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value))
    return value.filter((v): v is string => typeof v === "string");
  return [];
}

function isAttachmentLink(link: string) {
  const file = link.split(/[#|]/)[0].trim();
  const ext = path.posix.extname(file).toLowerCase();
  return ext !== "" && ext !== ".md";
}

export interface IndexedNote {
  path: string;
  content: string;
  revision: string;
  meta: CachedMetadata;
  mtime: number;
}

interface CachedNote {
  stamp: string;
  note: IndexedNote;
}

export interface NoteIndex {
  paths: string[];
  notes: Map<string, IndexedNote>;
  resolver: LinkResolver;
  skipped: string[];
  complete: boolean;
}

export interface NoteLink {
  kind: "link" | "embed" | "property";
  link: string;
  target: string | null;
  isAttachment: boolean;
}
