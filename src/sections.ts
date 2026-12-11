import { parseMetadata } from "./upstream/parseMetadata.js";
import { resolveSubpath } from "./upstream/linkResolution.js";
import { obsidianUrl } from "./note-index.js";
import type { Vault } from "./vault.js";

/** One heading section (`A#B` for nested headings) or one `^block`, revision-pinned. */
export async function readSection(vault: Vault, name: string, target: string) {
  const note = await vault.readWhole(name);
  const { start, end } = locate(note.content, target);
  const text = note.content.slice(start, end);
  const limit = vault.settings.limits.read_page_bytes;
  const bytes = Buffer.byteLength(text);
  const byteOffset = Buffer.byteLength(note.content.slice(0, start));
  return {
    path: name,
    target,
    revision: note.revision,
    content: bytes > limit ? truncateBytes(text, limit) : text,
    truncated: bytes > limit,
    byte_offset: byteOffset,
    bytes,
    line: note.content.slice(0, start).split("\n").length,
    url: obsidianUrl(vault, name) + encodeURIComponent("#" + target),
    ...(bytes > limit
      ? {
          hint: "Section exceeds one page; continue with read_note_tool from byte_offset",
        }
      : {}),
  };
}

/** Inserts text at the start or end of a heading's section, keeping the rest unchanged. */
export function insertUnderHeading(
  content: string,
  heading: string,
  text: string,
  position: "start" | "end",
) {
  if (heading.includes("^"))
    throw Error("Use a heading, not a block reference");
  const resolved = resolveSubpath(parseMetadata(content), heading);
  if (!resolved || resolved.type !== "heading")
    throw Error(`Heading not found: ${heading}`);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const body = text.replace(/\r?\n/g, eol).replace(/(\r?\n)+$/, "");
  if (position === "start") {
    const lineEnd = content.indexOf("\n", resolved.current.position.end.offset);
    const at = lineEnd === -1 ? content.length : lineEnd + 1;
    const prefix = lineEnd === -1 ? eol : "";
    return content.slice(0, at) + prefix + body + eol + content.slice(at);
  }
  const sectionEnd = resolved.end?.offset ?? content.length;
  const head = content.slice(0, sectionEnd).replace(/(?:\r?\n[ \t]*)+$/, "");
  const tail = content.slice(sectionEnd);
  return head + eol + body + eol + (tail ? eol + tail : "");
}

function locate(content: string, target: string) {
  const resolved = resolveSubpath(parseMetadata(content), target);
  if (!resolved)
    throw Error(
      target.includes("^")
        ? `Block not found: ${target}`
        : `Heading not found: ${target}`,
    );
  if (resolved.type === "block") {
    const block = resolved.list?.position ?? resolved.block.position;
    return { start: block.start.offset, end: block.end.offset };
  }
  return {
    start: resolved.start.offset,
    end: resolved.end?.offset ?? content.length,
  };
}

function truncateBytes(text: string, limit: number) {
  let out = "",
    used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch);
    if (used + size > limit) break;
    out += ch;
    used += size;
  }
  return out;
}
