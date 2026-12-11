import { readFileSync } from "node:fs";
import { logEvent } from "./audit-log.js";

export interface OwnerNotice {
  action: string;
  approval_id: string;
  confirmation_url?: string;
}

/**
 * Sends an ntfy push when a delete or rename waits for the owner. Topics can be
 * public, so the message never names notes; the link still needs owner sign-in.
 */
export function ownerNotifier(env: NodeJS.ProcessEnv) {
  if (!env.NTFY_URL) {
    if (env.NTFY_TOKEN_FILE) throw Error("NTFY_TOKEN_FILE needs NTFY_URL");
    return undefined;
  }
  const url = new URL(env.NTFY_URL);
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("NTFY_URL must be an HTTPS topic URL without credentials");
  const token = env.NTFY_TOKEN_FILE
    ? readFileSync(env.NTFY_TOKEN_FILE, "utf8").trim()
    : undefined;
  return async (notice: OwnerNotice) => {
    const what = notice.action === "rename" ? "A rename" : "A delete";
    const body = notice.confirmation_url
      ? `${what} in your vault is waiting for your confirmation.`
      : `${what} in your vault is waiting for your confirmation. On the server run: obsidian-mcp operations approve --id ${notice.approval_id}`;
    try {
      const response = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(5000),
        headers: {
          Title: "Obsidian vault: confirmation needed",
          Tags: "warning",
          Priority: "high",
          ...(notice.confirmation_url
            ? { Click: notice.confirmation_url }
            : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body,
      });
      logEvent("notify", { outcome: response.ok ? "ok" : "error" });
    } catch {
      logEvent("notify", { outcome: "error" });
    }
  };
}
