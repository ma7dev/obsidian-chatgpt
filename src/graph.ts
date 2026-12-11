import {
  INDEX_SCOPE,
  inDirectory,
  indexNotes,
  linkGraph,
  noteLinks,
  obsidianUrl,
  type NoteIndex,
} from "./note-index.js";
import type { Vault } from "./vault.js";

const MAX_RESULTS = 200;

/** Where one note links to: visible notes, unresolved names and attachments. */
export async function outgoingLinks(vault: Vault, name: string) {
  const index = await indexFor(vault, name);
  const note = index.notes.get(name)!;
  const notes = new Map<string, number>();
  const unresolved = new Map<string, number>();
  const attachments = new Set<string>();
  for (const link of noteLinks(index, note)) {
    if (link.isAttachment && !link.target) attachments.add(link.link);
    else if (!link.target) bump(unresolved, link.link.split(/[#|]/)[0].trim());
    else if (link.target !== name) bump(notes, link.target);
  }
  return {
    path: name,
    links: counted(notes).map((n) => ({
      ...n,
      url: obsidianUrl(vault, n.path),
    })),
    unresolved: counted(unresolved).map(({ path, count }) => ({
      link: path,
      count,
    })),
    attachments: [...attachments].sort().slice(0, MAX_RESULTS),
    scope: INDEX_SCOPE,
  };
}

/** Vault-wide link health, like Obsidian's unresolved, orphans and dead-ends views. */
export async function graphIssues(
  vault: Vault,
  kind: GraphIssue,
  directory?: string,
) {
  const index = await indexNotes(vault);
  const { outgoing, incoming } = linkGraph(index);
  const visible = [...index.notes.keys()].filter((n) =>
    inDirectory(n, directory),
  );
  let items: unknown[];
  switch (kind) {
    case "unresolved": {
      const found = new Map<string, { count: number; sources: Set<string> }>();
      for (const name of visible)
        for (const link of noteLinks(index, index.notes.get(name)!)) {
          if (link.target || link.isAttachment) continue;
          const key = link.link.split(/[#|]/)[0].trim();
          const entry = found.get(key) ?? { count: 0, sources: new Set() };
          entry.count++;
          entry.sources.add(name);
          found.set(key, entry);
        }
      items = [...found]
        .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
        .map(([link, { count, sources }]) => ({
          link,
          count,
          sources: [...sources].sort().slice(0, 10),
        }));
      break;
    }
    case "orphans":
      items = visible.filter((n) => !incoming.get(n)!.size);
      break;
    case "dead_ends":
      items = visible.filter((n) => !outgoing.get(n)!.size);
      break;
    default: {
      const exhaustive: never = kind;
      throw Error(`Unknown graph check: ${exhaustive}`);
    }
  }
  return {
    kind,
    directory: directory ?? null,
    total: items.length,
    items: items.slice(0, MAX_RESULTS),
    truncated: items.length > MAX_RESULTS,
    complete: index.complete,
    skipped: index.skipped.length,
    scope: INDEX_SCOPE,
  };
}

/** The visible note with the most backlinks, for graph views opened without a note. */
export async function mostLinkedNote(vault: Vault) {
  const { incoming } = linkGraph(await indexNotes(vault));
  const [top] = [...incoming].sort(
    (a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]),
  );
  if (!top) throw Error("The vault has no visible notes");
  return top[0];
}

/** Notes within `depth` link-hops of a note, with the edges between them. */
export async function neighborhood(
  vault: Vault,
  name: string,
  depth: number,
  direction: Direction,
  limit: number,
) {
  const index = await indexFor(vault, name);
  const graph = linkGraph(index);
  const seen = new Map<string, number>([[name, 0]]);
  let frontier = [name],
    isTruncated = false;
  for (let hop = 1; hop <= depth && frontier.length && !isTruncated; hop++) {
    const next: string[] = [];
    for (const node of frontier)
      for (const neighbor of neighbors(graph, node, direction)) {
        if (seen.has(neighbor)) continue;
        if (seen.size >= limit) {
          isTruncated = true;
          break;
        }
        seen.set(neighbor, hop);
        next.push(neighbor);
      }
    frontier = next;
  }
  const edges: { from: string; to: string }[] = [];
  for (const from of seen.keys())
    for (const to of graph.outgoing.get(from)!)
      if (seen.has(to)) edges.push({ from, to });
  return {
    path: name,
    depth,
    direction,
    nodes: [...seen].map(([node, distance]) => ({
      path: node,
      distance,
      links_out: graph.outgoing.get(node)!.size,
      links_in: graph.incoming.get(node)!.size,
      url: obsidianUrl(vault, node),
    })),
    edges,
    truncated: isTruncated,
    complete: index.complete,
    scope: INDEX_SCOPE,
  };
}

/** Shortest chain of links between two notes, following links in either direction. */
export async function linkPath(
  vault: Vault,
  from: string,
  to: string,
  maxHops: number,
) {
  const index = await indexFor(vault, from);
  if (!index.notes.has(to)) throw Error("Target note not found");
  const graph = linkGraph(index);
  const previous = new Map<string, string | null>([[from, null]]);
  let frontier = [from];
  for (let hop = 0; hop < maxHops && !previous.has(to); hop++) {
    const next: string[] = [];
    for (const node of frontier)
      for (const neighbor of neighbors(graph, node, "both"))
        if (!previous.has(neighbor)) {
          previous.set(neighbor, node);
          next.push(neighbor);
        }
    frontier = next;
  }
  if (!previous.has(to))
    return {
      from,
      to,
      found: false,
      path: [],
      max_hops: maxHops,
      complete: index.complete,
    };
  const chain: string[] = [];
  for (let node: string | null = to; node; node = previous.get(node)!)
    chain.unshift(node);
  return {
    from,
    to,
    found: true,
    hops: chain.length - 1,
    path: chain.map((node, i) => ({
      path: node,
      url: obsidianUrl(vault, node),
      ...(i === 0
        ? {}
        : {
            via: graph.outgoing.get(chain[i - 1])!.has(node)
              ? "links_to"
              : "linked_from",
          }),
    })),
    max_hops: maxHops,
    complete: index.complete,
  };
}

async function indexFor(vault: Vault, name: string): Promise<NoteIndex> {
  await vault.resolve(name);
  const index = await indexNotes(vault);
  if (!index.paths.includes(name)) throw Error("Note not found");
  if (!index.notes.has(name))
    throw Error("Note could not be parsed; it may exceed the size limit");
  return index;
}

function neighbors(
  graph: ReturnType<typeof linkGraph>,
  node: string,
  direction: Direction,
) {
  const out = direction === "in" ? [] : [...graph.outgoing.get(node)!];
  const inn = direction === "out" ? [] : [...graph.incoming.get(node)!];
  return [...new Set([...out, ...inn])].sort();
}

function bump(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function counted(map: Map<string, number>) {
  return [...map]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_RESULTS)
    .map(([path, count]) => ({ path, count }));
}

export const GRAPH_ISSUES = ["unresolved", "orphans", "dead_ends"] as const;
export type GraphIssue = (typeof GRAPH_ISSUES)[number];
export const DIRECTIONS = ["out", "in", "both"] as const;
export type Direction = (typeof DIRECTIONS)[number];
