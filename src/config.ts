import * as fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseSettings } from "./settings.js";
import { policySchema } from "./policy.js";
export const LISTEN_HOSTS = ["127.0.0.1", "0.0.0.0", "::1", "::"] as const;
export const configSchema = z
  .object({
    version: z.literal(1),
    server: z
      .object({
        vault: z.string().min(1),
        state: z.string().min(1),
        host: z.enum(LISTEN_HOSTS).default("127.0.0.1"),
        sync_status_file: z.string().min(1).optional(),
        port: z.number().int().min(1).max(65535).default(18741),
      })
      .strict(),
    settings: z.unknown().transform(parseSettings),
    policy: policySchema,
  })
  .strict();
export function outside(root: string, candidate: string) {
  let ancestor = path.resolve(candidate),
    suffix: string[] = [];
  while (!fs.existsSync(ancestor)) {
    suffix.unshift(path.basename(ancestor));
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw Error("Invalid path");
    ancestor = parent;
  }
  const real = path.resolve(fs.realpathSync(ancestor), ...suffix);
  if (real === root || real.startsWith(root + path.sep))
    throw Error("Configuration and state must be outside the vault");
}
