import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { z } from "zod";
import { packageInfo } from "./version.js";
const syncSchema = z
  .object({
    observed_at: z.string().datetime(),
    process_running: z.boolean(),
    last_activity_at: z.string().datetime().nullable(),
    last_success_at: z.string().datetime().nullable().optional(),
  })
  .strict();
export async function health(
  root: string,
  journal: string,
  syncFile = process.env.SYNC_STATUS_PATH,
  now = Date.now(),
) {
  let accessible = false;
  try {
    await fs.access(root, constants.R_OK);
    accessible = (await fs.stat(root)).isDirectory();
  } catch {}
  let database = "not_initialized",
    pending = 0,
    uncertain = 0;
  const dbFile = path.join(journal, "permissions.sqlite");
  try {
    await fs.access(dbFile);
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const row = db
        .prepare(
          "SELECT SUM(state='pending' AND expires>?) AS pending,SUM(state IN ('running','uncertain')) AS uncertain FROM operations",
        )
        .get(now) as any;
      pending = Number(row.pending ?? 0);
      uncertain = Number(row.uncertain ?? 0);
      database = "available";
    } finally {
      db.close();
    }
  } catch (e: any) {
    if (e.code !== "ENOENT") database = "unavailable";
  }
  let sync: Record<string, unknown> = {
    status: "not_configured",
    delivery_verified: false,
  };
  if (syncFile)
    try {
      const stat = await fs.stat(syncFile);
      if (stat.size > 4096) throw Error("Oversized status");
      const data = syncSchema.parse(
        JSON.parse(await fs.readFile(syncFile, "utf8")),
      );
      const age = now - Date.parse(data.observed_at);
      sync = {
        ...data,
        status:
          age < 0 || age > 300000
            ? "stale"
            : data.process_running
              ? "running"
              : "stopped",
        delivery_verified: false,
      };
    } catch {
      sync = { status: "unavailable", delivery_verified: false };
    }
  return {
    ...packageInfo,
    uptime_seconds: Math.floor(process.uptime()),
    node_version: process.versions.node,
    status:
      accessible && database !== "unavailable" && uncertain === 0
        ? "healthy"
        : "attention_required",
    vault_accessible: accessible,
    permissions: { database, pending, uncertain },
    sync,
  };
}
