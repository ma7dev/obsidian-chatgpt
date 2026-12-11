import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { IndexedNote, NoteIndex } from "./note-index.js";

const CHUNK_CHARS = 1200;
const MAX_CHUNKS_PER_NOTE = 40;
const BATCH = 32;
const REQUEST_TIMEOUT_MS = 60_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Optional search by meaning. Off unless the owner sets EMBEDDINGS_URL to an
 * OpenAI-compatible /embeddings endpoint (for example local Ollama). Only
 * policy-visible note text is sent there, and only visible notes are returned.
 */
export function embeddingsConfig(
  env: NodeJS.ProcessEnv,
): EmbeddingsConfig | undefined {
  if (!env.EMBEDDINGS_URL) {
    if (env.EMBEDDINGS_MODEL || env.EMBEDDINGS_API_KEY_FILE)
      throw Error(
        "EMBEDDINGS_MODEL and EMBEDDINGS_API_KEY_FILE need EMBEDDINGS_URL",
      );
    return undefined;
  }
  const url = new URL(env.EMBEDDINGS_URL);
  if (url.username || url.password)
    throw Error("EMBEDDINGS_URL must not contain credentials");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK.has(url.hostname))
  )
    throw Error("EMBEDDINGS_URL must use HTTPS unless it is on this machine");
  if (!env.EMBEDDINGS_MODEL)
    throw Error("EMBEDDINGS_URL needs EMBEDDINGS_MODEL");
  return {
    url: url.href,
    model: env.EMBEDDINGS_MODEL,
    apiKey: env.EMBEDDINGS_API_KEY_FILE
      ? readFileSync(env.EMBEDDINGS_API_KEY_FILE, "utf8").trim()
      : undefined,
  };
}

export function semanticIndex(journal: string, config: EmbeddingsConfig) {
  mkdirSync(journal, { recursive: true, mode: 0o700 });
  const open = () => {
    const db = new DatabaseSync(path.join(journal, "embeddings.sqlite"));
    db.exec(`CREATE TABLE IF NOT EXISTS chunks(
      path TEXT NOT NULL, ord INTEGER NOT NULL, revision TEXT NOT NULL,
      model TEXT NOT NULL, start INTEGER NOT NULL, vector BLOB NOT NULL,
      PRIMARY KEY(path, ord))`);
    return db;
  };
  const embed = async (texts: string[]) => {
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: config.model, input: texts }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok)
      throw Error(`Embeddings endpoint answered ${response.status}`);
    const body: any = await response.json();
    const data = Array.isArray(body?.data) ? body.data : [];
    if (data.length !== texts.length)
      throw Error("Embeddings endpoint returned the wrong number of vectors");
    return data
      .sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
      .map((d: any) => normalize(d.embedding));
  };

  /** Embeds notes whose revision changed, until the deadline; drops notes no longer visible. */
  async function refresh(index: NoteIndex, deadline = Infinity) {
    const db = open();
    try {
      const stored = new Map<string, string>();
      for (const row of db
        .prepare("SELECT path, revision, model FROM chunks WHERE ord = 0")
        .all() as any[])
        stored.set(row.path, `${row.revision}:${row.model}`);
      const visible = new Set(index.paths);
      const drop = db.prepare("DELETE FROM chunks WHERE path = ?");
      for (const name of stored.keys()) if (!visible.has(name)) drop.run(name);
      const stale = [...index.notes.values()].filter(
        (note) => stored.get(note.path) !== `${note.revision}:${config.model}`,
      );
      const insert = db.prepare(
        "INSERT INTO chunks(path, ord, revision, model, start, vector) VALUES (?, ?, ?, ?, ?, ?)",
      );
      let done = 0;
      for (const note of stale) {
        if (Date.now() > deadline) break;
        const chunks = chunkNote(note);
        const vectors: Float32Array[] = [];
        for (let i = 0; i < chunks.length; i += BATCH)
          vectors.push(
            ...(await embed(chunks.slice(i, i + BATCH).map((c) => c.text))),
          );
        db.exec("BEGIN");
        try {
          drop.run(note.path);
          chunks.forEach((chunk, ord) =>
            insert.run(
              note.path,
              ord,
              note.revision,
              config.model,
              chunk.start,
              Buffer.from(vectors[ord].buffer),
            ),
          );
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
        done++;
      }
      return {
        model: config.model,
        indexed: index.notes.size - (stale.length - done),
        pending: stale.length - done,
      };
    } finally {
      db.close();
    }
  }

  /** Fresh chunk vectors of visible notes, grouped by note. */
  function vectors(index: NoteIndex, only?: Set<string>) {
    const db = open();
    try {
      const out = new Map<string, { start: number; vector: Float32Array }[]>();
      for (const row of db
        .prepare(
          "SELECT path, revision, start, vector FROM chunks WHERE model = ?",
        )
        .all(config.model) as any[]) {
        const note = index.notes.get(row.path);
        if (!note || note.revision !== row.revision) continue;
        if (only && !only.has(row.path)) continue;
        const bytes = row.vector as Uint8Array;
        const vector = new Float32Array(
          bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ),
        );
        const list = out.get(row.path) ?? [];
        list.push({ start: row.start, vector });
        out.set(row.path, list);
      }
      return out;
    } finally {
      db.close();
    }
  }

  function rank(
    query: Float32Array,
    stored: ReturnType<typeof vectors>,
    exclude?: string,
  ) {
    const hits: SemanticHit[] = [];
    for (const [name, chunks] of stored) {
      if (name === exclude) continue;
      let best = -Infinity,
        start = 0;
      for (const chunk of chunks) {
        const score = dot(query, chunk.vector);
        if (score > best) {
          best = score;
          start = chunk.start;
        }
      }
      hits.push({ path: name, score: best, start });
    }
    return hits.sort(
      (a, b) => b.score - a.score || a.path.localeCompare(b.path),
    );
  }

  return {
    model: config.model,
    refresh,
    async search(index: NoteIndex, query: string, candidates: Set<string>) {
      const [vector] = await embed([query]);
      return rank(vector, vectors(index, candidates));
    },
    /** Notes closest in meaning to one note, from its stored chunks. */
    similar(index: NoteIndex, name: string) {
      const stored = vectors(index);
      const own = stored.get(name);
      if (!own?.length) return null;
      const mean = new Float32Array(own[0].vector.length);
      for (const { vector } of own)
        for (let i = 0; i < mean.length; i++) mean[i] += vector[i];
      return rank(normalize(Array.from(mean)), stored, name);
    },
  };
}

/** Heading sections split on paragraph breaks, each prefixed with title and heading. */
export function chunkNote(note: IndexedNote) {
  const title = path.posix.basename(note.path, ".md");
  const bodyStart = note.meta.frontmatterPosition?.end.offset ?? 0;
  const starts = [
    bodyStart,
    ...(note.meta.headings ?? [])
      .map((h) => h.position.start.offset)
      .filter((o) => o > bodyStart),
  ];
  const chunks: { start: number; text: string }[] = [];
  starts.forEach((start, i) => {
    const end = starts[i + 1] ?? note.content.length;
    const section = note.content.slice(start, end);
    const heading = (note.meta.headings ?? []).find(
      (h) => h.position.start.offset === start,
    )?.heading;
    let offset = 0;
    while (offset < section.length && chunks.length < MAX_CHUNKS_PER_NOTE) {
      let cut = Math.min(section.length, offset + CHUNK_CHARS);
      if (cut < section.length) {
        const para = section.lastIndexOf("\n\n", cut);
        if (para > offset + CHUNK_CHARS / 2) cut = para;
      }
      const text = section.slice(offset, cut).trim();
      if (text)
        chunks.push({
          start: start + offset,
          text: [title, heading, text].filter(Boolean).join("\n"),
        });
      offset = cut;
    }
  });
  return chunks.length ? chunks : [{ start: 0, text: title }];
}

function normalize(values: number[]) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.some((v) => typeof v !== "number")
  )
    throw Error("Embeddings endpoint returned an invalid vector");
  const norm = Math.hypot(...values) || 1;
  return Float32Array.from(values, (v) => v / norm);
}

function dot(a: Float32Array, b: Float32Array) {
  if (a.length !== b.length) return -Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

export type SemanticIndex = ReturnType<typeof semanticIndex>;

export interface SemanticHit {
  path: string;
  score: number;
  start: number;
}

interface EmbeddingsConfig {
  url: string;
  model: string;
  apiKey?: string;
}
