import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
const directory = z
  .string()
  .min(1)
  .refine(
    (s) =>
      !/[\p{Cc}\p{Cf}\\:*?"<>|]/u.test(s) &&
      !s.split("/").some((p) => !p || p.startsWith(".")),
    "Use a vault-relative directory",
  );
const template = z
  .string()
  .max(80)
  .refine(
    (s) =>
      s.includes("{title}") &&
      !/[\p{Cc}\p{Cf}\\/:*?"<>|]/u.test(s) &&
      !s.replace(/\{(date|time|title|agent)\}/g, "").match(/[{}]/) &&
      !s.startsWith(".") &&
      s.endsWith(".md"),
    "Use {date}, {time}, {title}, optional {agent} and a .md suffix",
  );
const agentName = z
  .string()
  .regex(
    /^[a-z][a-z0-9_-]{0,31}$/,
    "Agent must be a short lowercase label, e.g. chatgpt or gemini",
  );
const schema = z
  .object({
    version: z.literal(1).default(1),
    capture: z
      .object({
        directory: directory.default("Inbox"),
        timezone: z
          .string()
          .refine((s) => {
            try {
              new Intl.DateTimeFormat("en", { timeZone: s });
              return true;
            } catch {
              return false;
            }
          }, "Invalid IANA timezone")
          .default("UTC"),
        filename: template.default("{date} {time} {title}.md"),
        alternate_filename: template.default("{title}.md"),
        agent: agentName.optional(),
      })
      .strict()
      .superRefine((capture, ctx) => {
        for (const key of ["filename", "alternate_filename"] as const)
          if (capture[key].includes("{agent}") && !capture.agent)
            ctx.addIssue({
              code: "custom",
              message: `${key} uses {agent}, so capture.agent is required`,
              path: ["agent"],
            });
      })
      .default({
        directory: "Inbox",
        timezone: "UTC",
        filename: "{date} {time} {title}.md",
        alternate_filename: "{title}.md",
      }),
    limits: z
      .object({
        note_bytes: z.number().int().min(1).max(1048576).default(1048576),
        read_page_bytes: z.number().int().min(4).max(16384).default(16384),
        max_notes: z.number().int().min(1).max(1000000).default(100000),
      })
      .strict()
      .default({
        note_bytes: 1048576,
        read_page_bytes: 16384,
        max_notes: 100000,
      }),
    obsidian: z
      .object({
        vault_name: z.string().min(1).max(255).optional(),
        daily_notes: z
          .object({
            folder: z.union([directory, z.literal("")]).default(""),
            format: z.string().min(1).max(64).default("YYYY-MM-DD"),
          })
          .strict()
          .optional(),
        templates_folder: directory.optional(),
      })
      .strict()
      .optional(),
    features: z
      .object({
        preset: z.enum(["light", "standard", "full"]).default("standard"),
        scan_cache: z.boolean().optional(),
        vault_tools: z.boolean().optional(),
        graph_view: z.boolean().optional(),
        semantic: z
          .object({
            enabled: z.boolean().optional(),
            engine: z.enum(["external", "managed"]).optional(),
            build: z.enum(["background", "on_search", "manual"]).optional(),
            index_budget_seconds: z.number().int().min(0).max(120).optional(),
            model: z.string().min(1).max(300).optional(),
            threads: z.number().int().min(1).max(256).optional(),
            idle_stop_minutes: z.number().int().min(1).max(1440).optional(),
            copy_index_from: z
              .string()
              .max(1000)
              .refine(
                path.isAbsolute,
                "copy_index_from must be an absolute path",
              )
              .optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type Settings = z.infer<typeof schema>;
/** Settings that decide what an approval covers; resource switches are left out. */
export function permissionSettings(settings: Settings) {
  const { features: _features, ...rest } = settings;
  return rest;
}
export function parseSettings(value: unknown): Settings {
  return schema.parse(value);
}
export function loadSettings(
  file = process.env.SETTINGS_PATH,
  vault = process.env.VAULT_PATH,
): Settings {
  if (!file) return parseSettings({});
  const resolved = realpathSync(file);
  if (vault) {
    const root = realpathSync(vault);
    if (resolved === root || resolved.startsWith(root + path.sep))
      throw Error("Settings must be outside the vault");
  }
  const data = parse(readFileSync(resolved, "utf8"), { maxAliasCount: 0 });
  return parseSettings(data?.settings ?? data);
}
