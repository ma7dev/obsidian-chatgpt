import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
const scope = z
  .string()
  .refine(
    (s) =>
      s === "*" ||
      (s.length > 0 &&
        !s.startsWith("/") &&
        !s.includes("\\") &&
        !s.split("/").some((p) => p === ".." || p === ".")),
    "Use a vault-relative path or *",
  );
export const policySchema = z
  .object({
    version: z.literal(1),
    read: z.array(scope),
    write: z.array(scope),
    deny: z.array(scope),
    deny_write_names: z.array(z.string().min(1)),
    auto_create_directories: z.array(scope).default([]),
    grant_ttl_hours: z.number().int().min(1).max(168).default(24),
    approval_ttl_minutes: z.number().int().min(1).max(60).default(15),
    approve_existing: z.boolean().default(false),
    missing_chat_approval: z.enum(["deny", "operation"]).default("deny"),
    approval_mode: z.enum(["server", "chat"]).default("server"),
    owner_confirmation_form: z.boolean().optional(),
    write_access: z.enum(["token", "policy"]).default("token"),
  })
  .strict();
export type Policy = z.input<typeof policySchema>;
export const readOnlyPolicy: Policy = {
  version: 1,
  read: ["*"],
  write: [],
  deny: [],
  deny_write_names: ["AGENTS.md", "CLAUDE.md", "_AI_INSTRUCTIONS.md"],
};
export function loadPolicy(file: string | undefined, vault: string): Policy {
  if (!file) return readOnlyPolicy;
  const root = realpathSync(vault),
    resolved = realpathSync(file);
  if (resolved === root || resolved.startsWith(root + path.sep))
    throw Error("Policy must be outside the vault");
  const data = parse(readFileSync(resolved, "utf8"), { maxAliasCount: 0 });
  return policySchema.parse(data?.policy ?? data);
}
const matches = (name: string, scope: string) =>
  scope === "*" ||
  name === scope.replace(/\/$/, "") ||
  (scope.endsWith("/") && name.startsWith(scope));
export function permitted(
  policy: Policy,
  name: string,
  write = false,
): boolean {
  if (name.split("/").some((p) => p.startsWith("."))) return false;
  if (policy.deny.some((s) => matches(name, s))) return false;
  if (write && policy.deny_write_names.includes(path.posix.basename(name)))
    return false;
  return (write ? policy.write : policy.read).some((s) => matches(name, s));
}
export function mayTraverse(policy: Policy, dir: string): boolean {
  if (!dir) return true;
  if (
    dir.split("/").some((p) => p.startsWith(".")) ||
    policy.deny.some((s) => matches(dir, s))
  )
    return false;
  return policy.read.some((s) => matches(dir, s) || s.startsWith(dir + "/"));
}
