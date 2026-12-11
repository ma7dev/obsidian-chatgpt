import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { Policy } from "./policy.js";
import { NotAppliedError } from "./locks.js";
import {
  OWNER_CONFIRMED_ACTIONS,
  OWNER_CONFIRMED_EVENT,
} from "./owner-confirmation.js";
const canonical = (v: any): any =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
const hash = (v: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(v)))
    .digest("hex");
export type Operation = {
  tool: string;
  args: any;
  action: "create" | "edit" | "delete" | "folder" | "rename";
  path: string;
};
export class Permissions {
  readonly db: DatabaseSync;
  readonly policyKey: string;
  readonly agent?: string;
  readonly captureDirectory?: string;
  constructor(
    directory: string,
    readonly actor: string,
    readonly chat: string | undefined,
    readonly policy: Policy,
    readonly now = () => Date.now(),
    configuration: unknown = null,
  ) {
    const capture =
      configuration &&
      typeof configuration === "object" &&
      "capture" in configuration
        ? (
            configuration as {
              capture?: { agent?: string; directory?: string };
            }
          ).capture
        : undefined;
    this.agent = capture?.agent;
    this.captureDirectory = capture?.directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, "permissions.sqlite");
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    const schema = Number(
      (this.db.prepare("PRAGMA user_version").get() as any).user_version,
    );
    if (schema > 1) {
      this.db.close();
      throw Error("Permissions schema is newer than this server supports");
    }
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, actor TEXT NOT NULL, chat TEXT NOT NULL, policy TEXT NOT NULL, payload TEXT NOT NULL, state TEXT NOT NULL, expires INTEGER NOT NULL, result TEXT);
      CREATE TABLE IF NOT EXISTS grants(actor TEXT NOT NULL, chat TEXT NOT NULL, policy TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(actor,chat,policy,path,kind));
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, operation TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL);`);
    if (schema === 0) this.db.exec("PRAGMA user_version=1");
    this.policyKey = hash([policy, configuration]);
  }
  close() {
    this.db.close();
  }
  event(id: string, event: string) {
    this.db
      .prepare("INSERT INTO events(operation,event,at) VALUES(?,?,?)")
      .run(id, event, this.now());
  }
  grant(name: string, kind: string) {
    if (!this.chat) return;
    this.db
      .prepare("INSERT OR REPLACE INTO grants VALUES(?,?,?,?,?,?)")
      .run(
        this.actor,
        this.chat,
        this.policyKey,
        name,
        kind,
        this.now() + (this.policy.grant_ttl_hours ?? 24) * 3600000,
      );
  }
  decision(op: Operation): { allowed: boolean; reason: string } {
    if (
      op.action === "delete" ||
      op.action === "folder" ||
      op.action === "rename"
    )
      return { allowed: false, reason: "explicit_approval_required" };
    if (
      this.agent &&
      this.captureDirectory &&
      inCapture(op.path, this.captureDirectory) &&
      !agentOwns(op.path, this.agent)
    )
      return { allowed: false, reason: "other_agent_note" };
    if (
      op.action === "create" &&
      (this.policy.auto_create_directories ?? []).some(
        (d) => d === "*" || op.path.startsWith(d.replace(/\/$/, "") + "/"),
      )
    )
      return { allowed: true, reason: "automatic_create_directory" };
    if (
      op.action === "edit" &&
      this.agent &&
      this.captureDirectory &&
      inCapture(op.path, this.captureDirectory) &&
      agentOwns(op.path, this.agent)
    )
      return { allowed: true, reason: "agent_owned_note" };
    if (!this.chat) return { allowed: false, reason: "missing_chat_identity" };
    const rows = this.db
      .prepare(
        "SELECT path,kind FROM grants WHERE actor=? AND chat=? AND policy=? AND expires>?",
      )
      .all(this.actor, this.chat, this.policyKey, this.now()) as {
      path: string;
      kind: string;
    }[];
    const granted = rows.some((g) =>
      g.kind === "folder"
        ? op.path.startsWith(g.path + "/")
        : op.action === "edit" && op.path === g.path,
    );
    return {
      allowed: granted,
      reason: granted ? "chat_grant" : "approval_required",
    };
  }
  allowed(op: Operation) {
    return this.decision(op).allowed;
  }
  pending(id: string, op: Operation) {
    return {
      status: "approval_required",
      saved: false,
      approval_id: id,
      action: op.action,
      ...(op.action === "rename"
        ? {
            destination: op.args.destination,
            affected_paths: op.args.affected_paths,
          }
        : {}),
      path:
        op.action === "create"
          ? op.path.slice(0, -"/capture.md".length)
          : op.path,
      ...(op.action === "create" ? { title: op.args.title } : {}),
      message: OWNER_CONFIRMED_ACTIONS.includes(op.action)
        ? "Only the owner can confirm this. The model cannot approve it. After the owner confirms, repeat the exact same call."
        : "Ask the user in chat. Call approve_operation_tool only after explicit approval. Folder approval permits create/edit, never delete.",
    };
  }
  /** True the first time per approval window, so the owner is pinged once. */
  markOwnerNotified(id: string) {
    const ttl = (this.policy.approval_ttl_minutes ?? 15) * 60000;
    if (
      this.db
        .prepare(
          "SELECT 1 FROM events WHERE operation=? AND event='owner_notified' AND at>?",
        )
        .get(id, this.now() - ttl)
    )
      return false;
    this.event(id, "owner_notified");
    return true;
  }
  ownerConfirmed(id: string) {
    const ttl = (this.policy.approval_ttl_minutes ?? 15) * 60000;
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM events WHERE operation=? AND event LIKE ? AND at>?",
        )
        .get(id, `${OWNER_CONFIRMED_EVENT}:%`, this.now() - ttl),
    );
  }
  receipt(op: Operation) {
    const row = this.db
      .prepare("SELECT result FROM operations WHERE id=? AND state='done'")
      .get(hash([this.actor, this.chat ?? "", this.policyKey, op])) as any;
    return row ? { ...JSON.parse(row.result), replayed: true } : undefined;
  }
  async execute(op: Operation, run: () => Promise<any>, approval?: string) {
    const id = hash([this.actor, this.chat ?? "", this.policyKey, op]);
    let row = this.db
      .prepare("SELECT * FROM operations WHERE id=?")
      .get(id) as any;
    if (row?.state === "done") return JSON.parse(row.result);
    if (row?.state === "rejected")
      throw Error("Operation was rejected; this exact operation will not run");
    if (row && !["pending", "not_applied"].includes(row.state))
      throw Error(
        "Operation needs operator reconciliation; do not retry blindly",
      );
    if (!this.chat && op.action === "folder")
      throw Error("Folder grants require conversation identity");
    const canApprove =
      Boolean(this.chat) || this.policy.missing_chat_approval === "operation";
    const needsOwner = OWNER_CONFIRMED_ACTIONS.includes(op.action);
    if (needsOwner && approval)
      throw Error(
        "Deletes and renames need the owner's own confirmation; a reported chat approval is not enough",
      );
    const allowed = needsOwner ? this.ownerConfirmed(id) : this.allowed(op);
    const expires =
      this.now() + (this.policy.approval_ttl_minutes ?? 15) * 60000;
    // Reopening needs a fresh approval; an expired approval ID is never honored.
    if (
      row &&
      !approval &&
      (row.state === "not_applied" || row.expires <= this.now())
    ) {
      this.db
        .prepare(
          "UPDATE operations SET state='pending',expires=? WHERE id=? AND state=?",
        )
        .run(expires, id, row.state);
      this.event(id, "reopened");
    }
    if (!row) {
      this.db
        .prepare("INSERT INTO operations VALUES(?,?,?,?,?,?,?,NULL)")
        .run(
          id,
          this.actor,
          this.chat ?? "",
          this.policyKey,
          JSON.stringify(op),
          "pending",
          expires,
        );
      this.event(id, "requested");
    }
    if (!allowed && !approval) {
      if (!canApprove)
        throw Error(
          "Chat identity required for approval; no shared permission fallback",
        );
      return this.pending(id, op);
    }
    if (!allowed && (approval !== id || !canApprove))
      throw Error("Invalid approval");
    const claimed = this.db
      .prepare(
        "UPDATE operations SET state='running' WHERE id=? AND state='pending' AND expires>?",
      )
      .run(id, this.now());
    if (claimed.changes !== 1)
      throw Error("Approval expired or operation already claimed");
    this.event(
      id,
      needsOwner
        ? "owner_confirmation_used"
        : allowed
          ? "policy_allowed"
          : "chat_approval_reported",
    );
    try {
      const result = await run();
      this.db.exec("BEGIN IMMEDIATE");
      try {
        if (op.action === "folder") this.grant(op.path, "folder");
        else if (result.saved && op.action !== "delete")
          this.grant(result.path, "note");
        this.db
          .prepare("UPDATE operations SET state='done',result=? WHERE id=?")
          .run(JSON.stringify(result), id);
        this.event(id, "completed");
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
      return result;
    } catch (e) {
      const notApplied = e instanceof NotAppliedError;
      this.db
        .prepare("UPDATE operations SET state=? WHERE id=?")
        .run(notApplied ? "not_applied" : "uncertain", id);
      this.event(id, notApplied ? "not_applied" : "reconciliation_required");
      throw e;
    }
  }
  approval(id: string, approve: boolean): Operation | null {
    const row = this.db
      .prepare(
        "SELECT * FROM operations WHERE id=? AND actor=? AND chat=? AND policy=? AND state='pending' AND expires>?",
      )
      .get(id, this.actor, this.chat ?? "", this.policyKey, this.now()) as any;
    if (
      (!this.chat && this.policy.missing_chat_approval !== "operation") ||
      !row
    )
      throw Error("Invalid, expired or wrong-chat approval");
    const op: Operation = JSON.parse(row.payload);
    if (approve && OWNER_CONFIRMED_ACTIONS.includes(op.action))
      throw Error(
        "Deletes and renames need the owner's own confirmation through the confirmation form, the confirmation page, or the terminal. approve_operation_tool can only reject them.",
      );
    if (!approve) {
      this.db
        .prepare(
          "UPDATE operations SET state='rejected' WHERE id=? AND state='pending'",
        )
        .run(id);
      this.event(id, "rejected");
      return null;
    }
    return op;
  }
}

function inCapture(name: string, directory: string) {
  return name.startsWith(directory.replace(/\/$/, "") + "/");
}

/** Notes this agent stamped in the capture directory, by filename tag. */
function agentOwns(name: string, agent: string) {
  const base = path.posix.basename(name);
  const tag = `(${agent})`;
  const i = base.indexOf(tag);
  return (
    i > 0 && base[i - 1] === " " && /[ .]/.test(base[i + tag.length] ?? "")
  );
}
