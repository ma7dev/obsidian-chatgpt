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
  type NoteIndex,
} from "./note-index.js";
import type { SemanticIndex } from "./semantic.js";
import type { Vault } from "./vault.js";

const K1 = 1.2;
const B = 0.75;
const TITLE_WEIGHT = 3;
const RRF_K = 60;

/**
 * Relevance-ranked search: BM25 over note text plus boosts for title, alias
 * and exact-phrase matches. Without a query, filters alone list notes by
 * most recent change.
 */
export async function findNotes(
  vault: Vault,
  input: FindInput,
  byMeaning?: MeaningSearch,
) {
  const { query = "", directory, tag, properties = {}, limit = 20 } = input;
  const semantic = byMeaning?.index;
  const mode = input.mode ?? (semantic ? "hybrid" : "keyword");
  if (mode !== "keyword" && !semantic)
    throw Error(
      "Search by meaning is off. The owner can turn it on with EMBEDDINGS_URL and EMBEDDINGS_MODEL; use mode keyword meanwhile",
    );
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
    mode,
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
  const wanted = new Set(terms);
  const docs = candidates.map((note) => ({
    note,
    ...termCounts(body(note), wanted),
  }));
  const avg = docs.reduce((sum, d) => sum + d.length, 0) / (docs.length || 1);
  const frequency = new Map<string, number>();
  for (const { counts } of docs)
    for (const term of counts.keys())
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const phrase = query.trim().toLowerCase();
  const scored = docs
    .map(({ note, counts, length }) => {
      let score = 0;
      for (const term of terms) {
        const tf = counts.get(term) ?? 0;
        if (!tf) continue;
        const df = frequency.get(term) ?? 0;
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
        score +=
          (idf * tf * (K1 + 1)) /
          (tf + K1 * (1 - B + (B * length) / (avg || 1)));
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
  const keywordOnly = (extra = {}) => ({
    ...base,
    total: scored.length,
    results: scored.slice(0, limit).map(({ note, score }) => ({
      ...result(vault, note, terms, phrase),
      score: Math.round(score * 1000) / 1000,
    })),
    ...extra,
  });
  if (mode === "keyword") return keywordOnly();
  let status, meaning;
  try {
    status = await refreshFor(byMeaning!, index);
    meaning = (
      await semantic!.search(
        index,
        query,
        new Set(candidates.map((c) => c.path)),
      )
    ).slice(0, 100);
  } catch (e) {
    if (mode === "semantic") throw e;
    return keywordOnly({
      mode: "keyword",
      semantic_error: `Search by meaning failed, so these are keyword results: ${(e as Error).message}`,
    });
  }
  const fused = new Map<
    string,
    { score: number; start?: number; by: string[] }
  >();
  const add = (name: string, rank: number, by: string, start?: number) => {
    const entry = fused.get(name) ?? { score: 0, by: [] };
    entry.score += 1 / (RRF_K + rank + 1);
    entry.by.push(by);
    if (start !== undefined) entry.start = start;
    fused.set(name, entry);
  };
  if (mode === "hybrid")
    scored.slice(0, 100).forEach((s, i) => add(s.note.path, i, "keyword"));
  meaning.forEach((m, i) => add(m.path, i, "meaning", m.start));
  const ranked = [...fused].sort(
    (a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]),
  );
  return {
    ...base,
    total: ranked.length,
    results: ranked.slice(0, limit).map(([name, hit]) => {
      const note = index.notes.get(name)!;
      const keyword = hit.by.includes("keyword");
      return {
        ...result(
          vault,
          note,
          keyword ? terms : [],
          keyword ? phrase : "",
          hit.start,
        ),
        score: Math.round(hit.score * 10000) / 10000,
        matched_by: hit.by,
      };
    }),
    semantic_index: status,
  };
}

/** Notes closest in meaning to one note. Needs search by meaning to be on. */
export async function similarNotes(
  vault: Vault,
  name: string,
  limit: number,
  byMeaning?: MeaningSearch,
) {
  const semantic = byMeaning?.index;
  if (!semantic)
    throw Error(
      "Search by meaning is off. The owner can turn it on with EMBEDDINGS_URL and EMBEDDINGS_MODEL",
    );
  await vault.resolve(name);
  const index = await indexNotes(vault);
  if (!index.notes.has(name)) throw Error("Note not found");
  const status = await refreshFor(byMeaning!, index);
  const hits = semantic.similar(index, name);
  if (!hits)
    return {
      path: name,
      results: [],
      semantic_index: status,
      hint: "This note is not indexed yet; try again shortly",
    };
  return {
    path: name,
    results: hits.slice(0, limit).map((hit) => ({
      ...result(vault, index.notes.get(hit.path)!, [], "", hit.start),
      similarity: Math.round(hit.score * 1000) / 1000,
    })),
    semantic_index: status,
    complete: index.complete,
    scope: INDEX_SCOPE,
  };
}

function result(
  vault: Vault,
  note: IndexedNote,
  terms: string[] = [],
  phrase = "",
  fallback?: number,
) {
  const { snippet, heading } = excerpt(note, terms, phrase, fallback);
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
function excerpt(
  note: IndexedNote,
  terms: string[],
  phrase: string,
  fallback?: number,
) {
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
  if (at === -1 && fallback !== undefined) at = Math.max(start, fallback);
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
  return text.toLowerCase().match(WORD) ?? [];
}

/** Word count and query-term counts of a text, without keeping its word list. */
function termCounts(text: string, terms: Set<string>) {
  const counts = new Map<string, number>();
  let length = 0;
  for (const [word] of text.matchAll(WORD)) {
    length++;
    const lower = word.toLowerCase();
    if (terms.has(lower)) counts.set(lower, (counts.get(lower) ?? 0) + 1);
  }
  return { counts, length };
}
const WORD = /[\p{L}\p{N}]+/gu;

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Embeds changed notes within the search budget and asks for a background pass if some are left. */
async function refreshFor(meaning: MeaningSearch, index: NoteIndex) {
  const status = await meaning.index.refresh(
    index,
    Date.now() + meaning.budgetMs,
  );
  if (status.pending) meaning.onPending?.();
  return status;
}

export interface MeaningSearch {
  index: SemanticIndex;
  budgetMs: number;
  onPending?: () => void;
}

export const SEARCH_MODES = ["keyword", "semantic", "hybrid"] as const;

interface FindInput {
  mode?: (typeof SEARCH_MODES)[number];
  query?: string;
  directory?: string;
  tag?: string;
  properties?: Record<string, unknown>;
  limit?: number;
}
