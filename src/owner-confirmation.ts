import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";

/** Actions the model can never approve on its own; only the owner can confirm them. */
export const OWNER_CONFIRMED_ACTIONS: readonly string[] = ["delete", "rename"];

export const OWNER_CONFIRMED_EVENT = "owner_confirmed";

export type ConfirmationChannel = "elicitation" | "web" | "terminal";

export interface PendingOwnerOperation {
  id: string;
  action: string;
  path: string;
  destination?: string;
  affectedPaths: string[];
  expires: number;
}

const OPERATION_ID = /^[a-f0-9]{64}$/;

function openDatabase(journal: string) {
  const file = path.join(journal, "permissions.sqlite");
  if (!existsSync(file)) return undefined;
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

/** A pending, unexpired delete or rename, or undefined. Never returns note content. */
export function findPendingOwnerOperation(
  journal: string,
  id: string,
  now = Date.now(),
): PendingOwnerOperation | undefined {
  if (!OPERATION_ID.test(id)) return undefined;
  const db = openDatabase(journal);
  if (!db) return undefined;
  try {
    const row = db
      .prepare(
        "SELECT payload,expires FROM operations WHERE id=? AND state='pending' AND expires>?",
      )
      .get(id, now) as { payload: string; expires: number } | undefined;
    if (!row) return undefined;
    const op = JSON.parse(row.payload);
    if (!OWNER_CONFIRMED_ACTIONS.includes(op.action)) return undefined;
    return {
      id,
      action: op.action,
      path: op.path,
      destination: op.args?.destination,
      affectedPaths: Array.isArray(op.args?.affected_paths)
        ? op.args.affected_paths
        : [],
      expires: row.expires,
    };
  } finally {
    db.close();
  }
}

/**
 * Records the owner's decision on a pending delete or rename. Confirming lets the
 * next identical request run; declining only logs it; rejecting ends it for good.
 */
export function recordOwnerDecision(
  journal: string,
  id: string,
  decision: "confirm" | "decline" | "reject",
  channel: ConfirmationChannel,
  now = Date.now(),
) {
  if (!findPendingOwnerOperation(journal, id, now))
    throw Error(
      "No pending delete or rename with that ID; it may have expired",
    );
  const db = openDatabase(journal)!;
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (decision === "reject")
        db.prepare(
          "UPDATE operations SET state='rejected' WHERE id=? AND state='pending'",
        ).run(id);
      db.prepare("INSERT INTO events(operation,event,at) VALUES(?,?,?)").run(
        id,
        decision === "confirm"
          ? `${OWNER_CONFIRMED_EVENT}:${channel}`
          : `owner_${decision === "reject" ? "rejected" : "declined"}:${channel}`,
        now,
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  } finally {
    db.close();
  }
}

/** Short, human-readable summary shown in confirmation forms and pages. */
export function describeOwnerOperation(op: {
  action: string;
  path: string;
  destination?: string;
  affectedPaths?: string[];
}) {
  if (op.action === "delete")
    return `Delete "${op.path}"? It moves to the server's recoverable trash.`;
  const others = (op.affectedPaths ?? []).filter((p) => p !== op.path);
  const shown = others.slice(0, 20).join(", ");
  const more = others.length > 20 ? ` and ${others.length - 20} more` : "";
  return `Rename "${op.path}" to "${op.destination}"${
    others.length ? ` and update links in ${shown}${more}` : ""
  }?`;
}
