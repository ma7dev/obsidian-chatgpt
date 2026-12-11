import * as fs from "node:fs/promises";
import path from "node:path";

/** Failure raised before any vault mutation; the operation may be requested again. */
export class NotAppliedError extends Error {}

export async function acquireLock(file: string) {
  try {
    return await fs.open(file, "wx", 0o600);
  } catch (e: any) {
    if (e.code !== "EEXIST") throw e;
    const name = path.basename(file);
    throw new NotAppliedError(
      `${name} is held by another write or was left by a crash. Nothing was changed. If no write is running, stop writers, inspect the journal, then run: obsidian-mcp locks clear --name ${name} --offline`,
    );
  }
}
