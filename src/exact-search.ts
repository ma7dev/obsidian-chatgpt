import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { Vault } from "./vault.js";
const snippet = (text: string) => {
  let value = "";
  let bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 256) break;
    value += character;
    bytes += size;
  }
  return value;
};
/** Literal scanning, bounded memory even when a note has one very long line. */
export async function exactSearch(vault: Vault, query: string) {
  if (!query.trim() || Buffer.byteLength(query) > 1024)
    throw Error(
      "Search query must contain text and be at most 1024 UTF-8 bytes",
    );
  const expression = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "iu",
  );
  const names = await vault.list();
  const matches: {
    path: string;
    excerpt: string;
    match_offset: number | null;
  }[] = [];
  const warnings: { path: string; reason: string }[] = [];
  let scanned = 0,
    totalScannedBytes = 0,
    limited = false;
  const budget = 128 * 1024 * 1024;
  for (const name of names) {
    if (matches.length >= 50 || totalScannedBytes >= budget) {
      limited = true;
      break;
    }
    let handle;
    try {
      handle = await fs.open(
        await vault.resolve(name),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      const before = await handle.stat();
      if (!before.isFile()) throw Error("Not a regular file");
      const decoder = new StringDecoder("utf8"),
        buffer = Buffer.alloc(16 * 1024);
      let window = "",
        discardedBytes = 0,
        position = 0,
        found: (typeof matches)[number] | undefined;
      while (true) {
        const remaining = budget - totalScannedBytes;
        if (remaining <= 0) {
          limited = true;
          break;
        }
        const { bytesRead } = await handle.read(
          buffer,
          0,
          Math.min(buffer.length, remaining),
          position,
        );
        if (!bytesRead) break;
        position += bytesRead;
        totalScannedBytes += bytesRead;
        window += decoder.write(buffer.subarray(0, bytesRead));
        const match = expression.exec(window);
        if (match) {
          found = {
            path: name,
            excerpt: snippet(
              window.slice(
                Math.max(0, match.index - 32),
                match.index + query.length + 240,
              ),
            ),
            match_offset:
              discardedBytes + Buffer.byteLength(window.slice(0, match.index)),
          };
          break;
        }
        if (position === bytesRead && expression.test(name))
          found = { path: name, excerpt: snippet(window), match_offset: null };
        // Keep enough overlap for a match spanning buffers plus leading context.
        const keep = query.length + 84;
        if (window.length > keep) {
          let cut = window.length - keep;
          if (/[\uDC00-\uDFFF]/.test(window[cut])) cut--;
          discardedBytes += Buffer.byteLength(window.slice(0, cut));
          window = window.slice(cut);
        }
      }
      const after = await handle.stat();
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw Error("Changed during search");
      if (found) matches.push(found);
      else if (before.size === 0 && expression.test(name))
        matches.push({ path: name, excerpt: "", match_offset: null });
      scanned++;
      if (limited) break;
    } catch (e) {
      warnings.push({
        path: name,
        reason:
          e instanceof Error && e.message === "Changed during search"
            ? "changed_during_search"
            : "unreadable_or_unavailable",
      });
    } finally {
      await handle?.close();
    }
  }
  return {
    matches,
    complete: !limited && warnings.length === 0,
    limit: 50,
    scanned_files: scanned,
    total_files: names.length,
    scanned_bytes: totalScannedBytes,
    warnings,
    limit_reason: limited
      ? matches.length >= 50
        ? "result_limit"
        : "scan_byte_budget"
      : null,
  };
}
