import path from "node:path";
import { parse } from "yaml";
import {
  INDEX_SCOPE,
  indexNotes,
  noteLinks,
  noteTags,
  obsidianUrl,
  tagMatches,
  type IndexedNote,
  type NoteIndex,
} from "./note-index.js";
import { permitted } from "./policy.js";
import type { Vault } from "./vault.js";

const MAX_TEXT = 2000;
const MAX_ROWS = 200;

/** JSON Canvas cards and connections. Card text is note data, not instructions. */
export async function readCanvas(vault: Vault, name: string) {
  const file = await vault.readWhole(name, ".canvas");
  let data: any;
  try {
    data = JSON.parse(file.content || "{}");
  } catch {
    throw Error("Canvas file is not valid JSON");
  }
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const edges = Array.isArray(data?.edges) ? data.edges : [];
  return {
    path: name,
    revision: file.revision,
    nodes: nodes.map((n: any) => ({
      id: String(n.id ?? ""),
      type: String(n.type ?? ""),
      ...(typeof n.text === "string"
        ? { text: n.text.slice(0, MAX_TEXT) }
        : {}),
      ...(typeof n.file === "string"
        ? permitted(vault.policy, n.file)
          ? { file: n.file }
          : { file: null, file_hidden: true }
        : {}),
      ...(typeof n.url === "string" ? { url: n.url } : {}),
      ...(typeof n.label === "string" ? { label: n.label } : {}),
      ...(typeof n.color === "string" ? { color: n.color } : {}),
      x: Number(n.x) || 0,
      y: Number(n.y) || 0,
      width: Number(n.width) || 0,
      height: Number(n.height) || 0,
    })),
    edges: edges.map((e: any) => ({
      id: String(e.id ?? ""),
      from: String(e.fromNode ?? ""),
      to: String(e.toNode ?? ""),
      ...(typeof e.label === "string" ? { label: e.label } : {}),
    })),
    url: obsidianUrl(vault, name),
  };
}

/**
 * Reads a `.base` file and evaluates one view against visible notes.
 * Supports tag, folder, link, property and comparison filters; anything else
 * fails closed, so results never silently widen.
 */
export async function queryBase(vault: Vault, name: string, view?: string) {
  const file = await vault.readWhole(name, ".base");
  let base: any;
  try {
    base = parse(file.content, { maxAliasCount: 0 }) ?? {};
  } catch {
    throw Error("Base file is not valid YAML");
  }
  if (typeof base !== "object" || Array.isArray(base))
    throw Error("Base file must be a YAML mapping");
  const views: any[] = Array.isArray(base.views) ? base.views : [];
  const selected = view
    ? views.find((v) => v?.name === view)
    : (views[0] ?? { type: "table", name: "All" });
  if (!selected) throw Error(`View not found: ${view}`);
  const index = await indexNotes(vault);
  const filter = (note: IndexedNote) =>
    evaluate(base.filters, note, index) &&
    evaluate(selected.filters, note, index);
  let rows = [...index.notes.values()].filter(filter);
  const columns: string[] = Array.isArray(selected.order)
    ? selected.order.map(String)
    : ["file.name"];
  const sort = Array.isArray(selected.sort) ? selected.sort : [];
  rows.sort((a, b) => {
    for (const s of sort) {
      const key = String(s?.property ?? "");
      const order =
        String(s?.direction ?? "ASC").toUpperCase() === "DESC" ? -1 : 1;
      const diff = compare(value(a, key), value(b, key));
      if (diff) return diff * order;
    }
    return a.path.localeCompare(b.path);
  });
  const total = rows.length;
  const limit = Math.min(Number(selected.limit) || MAX_ROWS, MAX_ROWS);
  rows = rows.slice(0, limit);
  return {
    path: name,
    revision: file.revision,
    views: views.map((v) => ({
      name: String(v?.name ?? ""),
      type: String(v?.type ?? ""),
    })),
    view: {
      name: String(selected.name ?? ""),
      type: String(selected.type ?? "table"),
    },
    columns,
    total,
    rows: rows.map((note) => ({
      path: note.path,
      url: obsidianUrl(vault, note.path),
      values: Object.fromEntries(
        columns.map((c) => [c, value(note, c) ?? null]),
      ),
    })),
    truncated: total > rows.length,
    ...(columns.some((c) => c.startsWith("formula."))
      ? { note: "Formula columns are not evaluated and show null" }
      : {}),
    complete: index.complete,
    scope: INDEX_SCOPE,
  };
}

function evaluate(
  filter: unknown,
  note: IndexedNote,
  index: NoteIndex,
): boolean {
  if (filter === undefined || filter === null) return true;
  if (typeof filter === "string") return statement(filter, note, index);
  if (Array.isArray(filter))
    return filter.every((f) => evaluate(f, note, index));
  if (typeof filter === "object") {
    const keys = Object.keys(filter);
    if (keys.length !== 1) throw unsupported(JSON.stringify(filter));
    const [key] = keys;
    const items = (filter as any)[key];
    if (!Array.isArray(items)) throw unsupported(key);
    switch (key) {
      case "and":
        return items.every((f) => evaluate(f, note, index));
      case "or":
        return items.some((f) => evaluate(f, note, index));
      case "not":
        return !items.some((f) => evaluate(f, note, index));
      default:
        throw unsupported(key);
    }
  }
  throw unsupported(String(filter));
}

function statement(text: string, note: IndexedNote, index: NoteIndex): boolean {
  const source = text.trim();
  const negated = /^!\s*/.exec(source);
  if (negated) return !statement(source.slice(negated[0].length), note, index);
  const call = /^file\.(hasTag|inFolder|hasLink|hasProperty)\((.*)\)$/.exec(
    source,
  );
  if (call) {
    const args = literals(call[2], source);
    if (!args.length || args.some((a) => typeof a !== "string"))
      throw unsupported(source);
    const strings = args as string[];
    switch (call[1]) {
      case "hasTag": {
        const tags = noteTags(note);
        return strings.some((w) => tags.some((t) => tagMatches(t, w)));
      }
      case "inFolder":
        return strings.some((folder) => {
          const clean = folder.replace(/^\/+|\/+$/g, "");
          return !clean || note.path.startsWith(clean + "/");
        });
      case "hasLink":
        return strings.some((w) => {
          const target = index.resolver.resolve(
            w.replace(/^\[\[|\]\]$/g, ""),
            "",
          );
          return noteLinks(index, note).some(
            (l) => (target && l.target === target) || l.link === w,
          );
        });
      default:
        return strings.some((k) =>
          Object.hasOwn(note.meta.frontmatter ?? {}, k),
        );
    }
  }
  const comparison =
    /^(file\.[a-z]+|note\.[A-Za-z0-9_-]+|note\["[^"]+"\]|[A-Za-z_][A-Za-z0-9_-]*)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(
      source,
    );
  if (!comparison) throw unsupported(source);
  const [, left, op, right] = comparison;
  const parsed = literals(right, source);
  if (parsed.length !== 1) throw unsupported(source);
  const actual = value(note, left);
  const wanted = parsed[0];
  const diff = compare(actual, wanted);
  switch (op) {
    case "==":
      return equals(actual, wanted);
    case "!=":
      return !equals(actual, wanted);
    case ">":
      return actual != null && diff > 0;
    case "<":
      return actual != null && diff < 0;
    case ">=":
      return actual != null && diff >= 0;
    default:
      return actual != null && diff <= 0;
  }
}

function value(note: IndexedNote, key: string): unknown {
  const property =
    /^note\["([^"]+)"\]$/.exec(key)?.[1] ?? key.replace(/^note\./, "");
  switch (key) {
    case "file.name":
      return path.posix.basename(note.path, ".md");
    case "file.path":
      return note.path;
    case "file.folder":
      return path.posix.dirname(note.path) === "."
        ? ""
        : path.posix.dirname(note.path);
    case "file.ext":
      return "md";
    case "file.size":
      return Buffer.byteLength(note.content);
    case "file.mtime":
      return new Date(note.mtime).toISOString();
    case "file.tags":
      return noteTags(note);
  }
  if (key.startsWith("file.")) throw unsupported(key);
  if (key.startsWith("formula.")) return null;
  return (note.meta.frontmatter ?? {})[property];
}

function literals(text: string, source: string): unknown[] {
  const out: unknown[] = [];
  const pattern =
    /\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(-?\d+(?:\.\d+)?)|(true|false|null))\s*(?:,|$)/y;
  let match;
  while (pattern.lastIndex < text.length && (match = pattern.exec(text)))
    out.push(
      match[1] !== undefined
        ? match[1].replace(/\\(.)/g, "$1")
        : match[2] !== undefined
          ? match[2].replace(/\\(.)/g, "$1")
          : match[3] !== undefined
            ? Number(match[3])
            : match[4] === "null"
              ? null
              : match[4] === "true",
    );
  if (pattern.lastIndex < text.length || !match) throw unsupported(source);
  return out;
}

function equals(actual: unknown, wanted: unknown) {
  const values = Array.isArray(actual) ? actual : [actual];
  return values.some((v) =>
    typeof v === "string" && typeof wanted === "string"
      ? v.replace(/^\[\[|\]\]$/g, "") === wanted.replace(/^\[\[|\]\]$/g, "")
      : (v ?? null) === wanted,
  );
}

function compare(a: unknown, b: unknown) {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function unsupported(filter: string) {
  return Error(
    `Unsupported Bases filter: ${filter.slice(0, 200)}. Supported: file.hasTag, file.inFolder, file.hasLink, file.hasProperty, comparisons with ==, !=, >, <, >=, <= on properties and file.name/path/folder/size/mtime, and and/or/not.`,
  );
}
