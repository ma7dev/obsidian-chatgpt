import { EDIT_BUILDERS } from "./edits.js";
import { verifyRenameRecovery } from "./rename.js";
import * as fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { Policy } from "./policy.js";
import { permitted } from "./policy.js";
import { permissionSettings, type Settings } from "./settings.js";
import { Permissions, type Operation } from "./permissions.js";
import { Vault } from "./vault.js";
import { health } from "./health.js";
import { indexNotes } from "./note-index.js";
import { semanticFor } from "./semantic.js";
import { resolveFeatures } from "./features.js";
import {
  describeOwnerOperation,
  findPendingOwnerOperation,
  recordOwnerDecision,
} from "./owner-confirmation.js";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
type Context = {
  vault: string;
  state: string;
  policy: Policy;
  settings: Settings;
  syncStatus?: string;
};
export async function operator(
  command: string,
  args: any,
  c: Context,
): Promise<any> {
  const journal = path.join(c.state, "journal"),
    vault = new Vault(c.vault, journal, c.policy, c.settings);
  if (command === "config validate")
    return {
      valid: true,
      warnings: c.policy.auto_create_directories?.some(
        (d) => !permitted(c.policy, d.replace(/\/$/, "") + "/check.md", true),
      )
        ? ["An automatic-create directory is outside the hard write scope"]
        : [],
    };
  if (command === "health") return health(c.vault, journal, c.syncStatus);
  if (command === "embeddings build") {
    const semantic = semanticFor(journal, resolveFeatures(c.settings).semantic);
    if (!semantic)
      throw Error(
        "Search by meaning is off. Set EMBEDDINGS_URL and EMBEDDINGS_MODEL, or turn on features.semantic",
      );
    return semantic.refresh(await indexNotes(vault));
  }
  if (command === "locks clear") {
    if (!args.offline)
      throw Error("Stop the API and Sync first, then pass --offline");
    if (!["write.lock", "capture.lock"].includes(args.name))
      throw Error("Choose write.lock or capture.lock");
    await fs.unlink(
      path.join(
        journal,
        args.name === "capture.lock" ? "captures/capture.lock" : "write.lock",
      ),
    );
    return { cleared: args.name };
  }
  if (command.startsWith("trash ")) {
    const dir = path.join(journal, "trash");
    if (command === "trash list") {
      const files = await fs.readdir(dir).catch((e: any) => {
        if (e.code === "ENOENT") return [];
        throw e;
      });
      return Promise.all(
        files
          .filter((f) => /^[a-f0-9]{32}\.json$/.test(f))
          .sort()
          .slice(0, 1000)
          .map(async (f) => {
            const r = JSON.parse(await fs.readFile(path.join(dir, f), "utf8"));
            return {
              id: f.slice(0, -5),
              path: r.path,
              revision: r.revision,
              deleted_at: r.deletedAt,
            };
          }),
      );
    }
    if (!args.offline)
      throw Error("Stop the API and Sync first, then pass --offline");
    if (!/^[a-f0-9]{32}$/.test(args.id ?? ""))
      throw Error("Invalid recovery ID");
    const r = JSON.parse(
      await fs.readFile(path.join(dir, args.id + ".json"), "utf8"),
    );
    if (typeof r.content !== "string" || sha(r.content) !== r.revision)
      throw Error("Recovery checksum mismatch");
    return {
      ...(await vault.write(r.path, r.content, undefined, true)),
      restored_from: args.id,
    };
  }
  if (command === "operations approve") {
    const op = findPendingOwnerOperation(journal, args.id ?? "");
    if (!op)
      throw Error(
        "No pending delete or rename with that ID; it may have expired",
      );
    const decision = args.reject ? "reject" : "confirm";
    recordOwnerDecision(journal, op.id, decision, "terminal");
    return {
      id: op.id,
      decision,
      summary: describeOwnerOperation(op),
      next:
        decision === "confirm"
          ? "Ask the assistant to repeat the same request within the approval time limit."
          : "The request will not run.",
    };
  }
  if (command === "permissions explain") {
    if (!["create", "edit", "delete"].includes(args.action) || !args.path)
      throw Error("Supply --path and --action create|edit|delete");
    if (!["read", "read-write"].includes(args["token-scope"] ?? "read"))
      throw Error("Invalid token scope");
    try {
      await vault.resolve(args.path, true);
      await vault.resolve(args.path);
    } catch {
      return { allowed: false, reason: "hard_policy_or_invalid_path" };
    }
    if (
      (args["token-scope"] ?? "read") === "read" &&
      c.policy.write_access !== "policy"
    )
      return { allowed: false, reason: "read_only_token" };
    if (c.policy.approval_mode !== "chat")
      return {
        allowed: false,
        reason: "legacy_server_mode_requires_proposal_check",
        dry_run: true,
      };
    const store = new Permissions(
      journal,
      args.actor ?? "",
      args.chat,
      c.policy,
      () => Date.now(),
      permissionSettings(c.settings),
    );
    try {
      return {
        ...store.decision({
          action: args.action,
          path: args.path,
          tool: "explain",
          args: {},
        }),
        dry_run: true,
        revision_checked: false,
      };
    } finally {
      store.close();
    }
  }
  let db: DatabaseSync;
  try {
    await fs.access(path.join(journal, "permissions.sqlite"));
    db = new DatabaseSync(path.join(journal, "permissions.sqlite"));
  } catch (e: any) {
    if (e.code === "ENOENT" && command.endsWith("list")) return [];
    throw e;
  }
  try {
    db.exec("PRAGMA busy_timeout=5000");
    if (command === "permissions list")
      return db
        .prepare(
          "SELECT rowid AS id,actor,chat,policy,path,kind,expires,expires>? AS unexpired FROM grants ORDER BY expires DESC LIMIT 1000",
        )
        .all(Date.now());
    if (command === "permissions revoke") {
      if (!/^[1-9][0-9]*$/.test(args.id ?? ""))
        throw Error("Supply grant ID from permissions list");
      db.exec("BEGIN IMMEDIATE");
      try {
        const changed = db
          .prepare("DELETE FROM grants WHERE rowid=?")
          .run(Number(args.id));
        if (!changed.changes) throw Error("Grant not found");
        db.prepare("INSERT INTO events(operation,event,at) VALUES(?,?,?)").run(
          "grant:" + args.id,
          "operator_revoked",
          Date.now(),
        );
        db.exec("COMMIT");
        return { revoked: args.id };
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
    if (command === "operations list")
      return db
        .prepare(
          "SELECT id,state,expires,actor,chat,json_extract(payload,'$.action') AS action,json_extract(payload,'$.path') AS path FROM operations ORDER BY rowid DESC LIMIT 1000",
        )
        .all();
    if (!/^[a-f0-9]{64}$/.test(args.id ?? ""))
      throw Error("Supply operation ID from operations list");
    const row = db
      .prepare("SELECT * FROM operations WHERE id=?")
      .get(args.id) as any;
    if (!row) throw Error("Operation not found");
    const op = JSON.parse(row.payload) as Operation;
    if (command === "operations inspect")
      return {
        ...row,
        payload: op,
        result: row.result ? JSON.parse(row.result) : null,
        events: db
          .prepare(
            "SELECT event,at FROM events WHERE operation=? ORDER BY id LIMIT 1000",
          )
          .all(args.id),
      };
    if (command !== "operations reconcile")
      throw Error("Unknown operator command");
    if (!args.offline)
      throw Error("Stop the API and Sync first, then pass --offline");
    if (!["applied", "not-applied"].includes(args.outcome))
      throw Error("Supply --outcome applied|not-applied");
    if (!["pending", "running", "uncertain"].includes(row.state))
      throw Error("Operation is already terminal");
    if (op.action === "folder")
      throw Error(
        "Folder grants require normal approval; cannot reconcile as a file write",
      );
    let target = op.path,
      expectedContent: string | undefined;
    if (op.action === "create") {
      const captureId = sha(
        JSON.stringify([row.actor, row.chat, op.args.request_id]),
      );
      try {
        target = JSON.parse(
          await fs.readFile(
            path.join(journal, "captures", captureId + ".json"),
            "utf8",
          ),
        ).path;
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
        throw Error(
          "Capture receipt is missing; cannot determine whether creation occurred",
        );
      }
      expectedContent = op.args.content;
    } else if (op.tool === "write_note_tool") expectedContent = op.args.content;
    else if (op.action === "edit") {
      const files = (await fs.readdir(journal)).filter((f) =>
        f.endsWith("-prepared.json"),
      );
      for (const file of files) {
        const r = JSON.parse(
          await fs.readFile(path.join(journal, file), "utf8"),
        );
        if (
          r.path === target &&
          r.before?.revision === op.args.expected_revision
        ) {
          const build = EDIT_BUILDERS[op.tool];
          if (build && build(r.before.content, op.args) === r.content)
            expectedContent = r.content;
        }
      }
    }
    const current = target
      ? await vault.readWhole(target).catch((e: any) => {
          if (e.code === "ENOENT") return null;
          throw e;
        })
      : null;
    let result: any;
    if (op.action === "rename") {
      result = await verifyRenameRecovery(vault, op.args.plan_id, args.outcome);
    } else if (args.outcome === "not-applied") {
      if (
        op.action === "create"
          ? current !== null
          : current?.revision !== op.args.expected_revision
      )
        throw Error("Cannot verify the operation was not applied");
      result = { saved: false, status: "operator_cancelled" };
    } else if (op.action === "delete") {
      if (current) throw Error("Note still exists");
      const files = await fs.readdir(path.join(journal, "trash"));
      let recovery: string | undefined;
      for (const file of files.filter((f) => /^[a-f0-9]{32}\.json$/.test(f))) {
        const r = JSON.parse(
          await fs.readFile(path.join(journal, "trash", file), "utf8"),
        );
        if (
          r.path === target &&
          r.revision === op.args.expected_revision &&
          sha(r.content) === r.revision
        )
          recovery = file.slice(0, -5);
      }
      if (!recovery) throw Error("No matching verified recovery copy");
      result = {
        path: target,
        deleted: true,
        recovery_id: recovery,
        sync: "not-verified",
      };
    } else {
      if (
        expectedContent === undefined ||
        !current ||
        current.revision !== sha(expectedContent)
      )
        throw Error("Current note does not match the intended result");
      result = {
        path: target,
        revision: current.revision,
        saved: true,
        sync: "not-verified",
      };
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const changed = db
        .prepare(
          "UPDATE operations SET state=?,result=? WHERE id=? AND state=?",
        )
        .run(
          args.outcome === "applied" ? "done" : "rejected",
          JSON.stringify({ ...result, reconciled: true }),
          args.id,
          row.state,
        );
      if (changed.changes !== 1)
        throw Error("Operation changed; inspect again");
      db.prepare("INSERT INTO events(operation,event,at) VALUES(?,?,?)").run(
        args.id,
        "operator_reconciled_" + args.outcome,
        Date.now(),
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { ...result, reconciled: true };
  } finally {
    db.close();
  }
}
