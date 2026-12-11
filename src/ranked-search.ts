import path from "node:path";
import {
  INDEX_SCOPE,
  inDirectory,
  indexNotes,
  noteAliases,
  noteTags,
  obsidianUrl,
  tagMatches,
  type IndexedNote,
} from "./note-index.js";
import type { Vault } from "./vault.js";

const K1 = 1.2;
const B = 0.75;
const TITLE_WEIGHT = 3;

/**
 * Relevance-ranked search: BM25 over note text plus boosts for title, alias
 * and exact-phrase matches. Without a query, filters alone list notes by
 * most recent change.
 */
export async function findNotes(vault: Vault, input: FindInput) {
  const { query = "", directory, tag, properties = {}, limit = 20 } = input;
  if (Buffer.byteLength(query) > 1024)
    throw Error("Search query must be at most 1024 UTF-8 bytes");
  const index = await indexNotes(vault);
  const candidates = [...index.notes.values()].filter(
    (note) =>
      inDirectory(note.path, directory) &&
      (!tag || noteTags(note).some((t) => tagMatches(t, tag))) &&
      matchesProperties(note, properties),
  );
  const terms = [...new Set(tokenize(query))];
  const base = {
    query,
    complete: index.complete,
    skipped: index.skipped.length,
    scope: INDEX_SCOPE,
  };
  if (!terms.length) {
    if (query.trim())
      throw Error("Search query needs at least one letter or number");
    const recent = candidates.sort((a, b) => b.mtime - a.mtime);
    return {
      ...base,
      total: recent.length,
      results: recent.slice(0, limit).map((note) => result(vault, note)),
    };
  }
  const docs = candidates.map((note) => ({
    note,
    tokens: tokenize(body(note)),
  }));
  const avg =
    docs.reduce((sum, d) => sum + d.tokens.length, 0) / (docs.length || 1);
  const frequency = new Map<string, number>();
  for (const { tokens } of docs)
    for (const term of new Set(tokens.filter((t) => terms.includes(t))))
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const phrase = query.trim().toLowerCase();
  const scored = docs
    .map(({ note, tokens }) => {
      const counts = new Map<string, number>();
      for (const t of tokens)
        if (terms.includes(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
      let score = 0;
      for (const term of terms) {
        const tf = counts.get(term) ?? 0;
        if (!tf) continue;
        const df = frequency.get(term) ?? 0;
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
        score +=
          (idf * tf * (K1 + 1)) /
          (tf + K1 * (1 - B + (B * tokens.length) / (avg || 1)));
      }
      const titleTokens = new Set(
        [title(note), ...noteAliases(note)].flatMap(tokenize),
      );
      const titleHits = terms.filter((t) => titleTokens.has(t)).length;
      score += (TITLE_WEIGHT * titleHits) / terms.length;
      if (terms.length > 1 && body(note).toLowerCase().includes(phrase))
        score += 1;
      return { note, score };
    })
    .filter((s) => s.score > 0)
    .sort(
      (a, b) => b.score - a.score || a.note.path.localeCompare(b.note.path),
    );
  return {
    ...base,
    total: scored.length,
    results: scored.slice(0, limit).map(({ note, score }) => ({
      ...result(vault, note, terms, phrase),
      score: Math.round(score * 1000) / 1000,
    })),
  };
}

function result(
  vault: Vault,
  note: IndexedNote,
  terms: string[] = [],
  phrase = "",
) {
  const { snippet, heading } = excerpt(note, terms, phrase);
  return {
    path: note.path,
    title: title(note),
    ...(snippet ? { snippet } : {}),
    ...(heading ? { heading } : {}),
    tags: noteTags(note).slice(0, 10),
    modified: new Date(note.mtime).toISOString(),
    url: obsidianUrl(vault, note.path),
  };
}

/** About 240 characters around the first match, with the heading path above it. */
function excerpt(note: IndexedNote, terms: string[], phrase: string) {
  const text = note.content;
  const lower = text.toLowerCase();
  const start = note.meta.frontmatterPosition?.end.offset ?? 0;
  let at = phrase ? lower.indexOf(phrase, start) : -1;
  for (const term of terms) {
    if (at !== -1) break;
    const match = new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}`, "u").exec(
      lower.slice(start),
    );
    if (match) at = start + match.index;
  }
  if (at === -1) return { snippet: "", heading: "" };
  const from = Math.max(start, at - 80);
  const snippet = text
    .slice(from, at + 160)
    .replace(/\s+/g, " ")
    .trim();
  const trail: { level: number; heading: string }[] = [];
  for (const h of note.meta.headings ?? []) {
    if (h.position.start.offset > at) break;
    while (trail.length && trail[trail.length - 1].level >= h.level)
      trail.pop();
    trail.push({ level: h.level, heading: h.heading });
  }
  return {
    snippet: (from > start ? "…" : "") + snippet,
    heading: trail.map((h) => h.heading).join(" > "),
  };
}

function matchesProperties(
  note: IndexedNote,
  properties: Record<string, unknown>,
) {
  const data = note.meta.frontmatter ?? {};
  return Object.entries(properties).every(([key, wanted]) => {
    if (!Object.hasOwn(data, key)) return false;
    const actual = data[key];
    const values = Array.isArray(actual) ? actual : [actual];
    return values.some((v) => sameValue(v, wanted));
  });
}

function sameValue(actual: unknown, wanted: unknown) {
  if (typeof actual === "string" && typeof wanted === "string")
    return (
      actual.toLowerCase() === wanted.toLowerCase() ||
      actual.replace(/^\[\[|\]\]$/g, "").toLowerCase() === wanted.toLowerCase()
    );
  return JSON.stringify(actual) === JSON.stringify(wanted);
}

function title(note: IndexedNote) {
  return path.posix.basename(note.path, ".md");
}

function body(note: IndexedNote) {
  const end = note.meta.frontmatterPosition?.end.offset ?? 0;
  return note.content.slice(end);
}

export function tokenize(text: string) {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface FindInput {
  query?: string;
  directory?: string;
  tag?: string;
  properties?: Record<string, unknown>;
  limit?: number;
}
