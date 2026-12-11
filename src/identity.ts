import { createHash } from "node:crypto";
// This extension is host-provided context, never a model-facing argument.
export const CONVERSATION_META = "dev.ma7.mcp/conversation";
export function conversationIdentity(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return;
  const fields = meta as Record<string, unknown>;
  const value = fields[CONVERSATION_META] ?? fields["openai/session"];
  if (typeof value !== "string" || !value.trim() || value.length > 1024) return;
  return createHash("sha256").update(value).digest("hex");
}
