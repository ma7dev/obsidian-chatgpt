import * as fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Vault } from "./vault.js";
import { captureFilename } from "./naming.js";
import { assertNoteSize } from "./limits.js";
import { acquireLock } from "./locks.js";
import { createLinkRewriter, isLinkableName } from "./upstream/renameLinks.js";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
type Change = { path: string; before: string; content: string };
type Plan = {
  id: string;
  owner: string;
  expires: number;
  path: string;
  to: string;
  revisions: Record<string, string>;
  changes: Change[];
};
const owner = (v: Vault, actor: string, chat?: string) =>
  hash(JSON.stringify([actor, chat ?? "", v.policy, v.settings]));
const planFile = (v: Vault, id: string) => {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid rename plan");
  return path.join(v.journal, "renames", id + ".json");
};
async function record(file: string, data: unknown) {
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(data));
    await handle.sync();
  } finally {
    await handle.close();
  }
}
export async function loadRename(
  v: Vault,
  id: string,
  actor: string,
  chat?: string,
): Promise<Plan> {
  const plan = JSON.parse(await fs.readFile(planFile(v, id), "utf8")) as Plan;
  if (plan.owner !== owner(v, actor, chat))
    throw Error("Wrong-owner rename plan");
  return plan;
}
export async function prepareRename(
  v: Vault,
  source: string,
  title: string,
  directory: string | undefined,
  revision: string,
  actor: string,
  chat?: string,
) {
  if (v.policy.approval_mode !== "chat")
    throw Error("Safe rename requires chat approval mode");
  const before = await v.readWhole(source);
  if (before.revision !== revision) throw Error("Revision conflict");
  await v.resolve(source, true);
  const dir = directory ?? path.posix.dirname(source);
  const inbox = v.settings.capture.directory;
  const template =
    dir === inbox || dir.startsWith(inbox + "/")
      ? v.settings.capture.filename
      : v.settings.capture.alternate_filename;
  const to =
    (dir === "." ? "" : dir + "/") +
    captureFilename(
      title,
      new Date(),
      1,
      v.settings.capture.timezone,
      template,
      v.settings.capture.agent,
    );
  if (source === to || !isLinkableName(path.posix.basename(to)))
    throw Error("Choose a different, linkable destination title");
  const dest = await v.resolve(to, true);
  try {
    await fs.lstat(dest);
    throw Error("Destination already exists");
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
  const notes = await v.list(),
    rewriter = createLinkRewriter(notes, new Map([[source, to]]));
  const plan: Plan = {
    id: randomUUID(),
    owner: owner(v, actor, chat),
    expires: Date.now() + 15 * 60000,
    path: source,
    to,
    revisions: {},
    changes: [],
  };
  let bytes = 0;
  for (const name of notes) {
    const note = await v.readWhole(name);
    bytes += Buffer.byteLength(note.content);
    if (bytes > 32 * 1024 * 1024)
      throw Error("Rename scan exceeds 32 MiB; narrow read policy");
    plan.revisions[name] = note.revision;
    const result = rewriter.rewrite(note.content, null, name);
    if (result.unwritable.length)
      throw Error("Rename cannot safely rewrite links in " + name);
    if (name === source || result.content !== note.content) {
      await v.resolve(name, true);
      assertNoteSize(result.content, v.settings.limits.note_bytes);
      plan.changes.push({
        path: name,
        before: note.content,
        content: result.content,
      });
    }
  }
  if (
    plan.changes.length > 100 ||
    Buffer.byteLength(JSON.stringify(plan)) > 8 * 1024 * 1024
  )
    throw Error("Rename change set exceeds safety limit");
  await fs.mkdir(path.join(v.journal, "renames"), {
    recursive: true,
    mode: 0o700,
  });
  await record(planFile(v, plan.id), plan);
  return {
    plan_id: plan.id,
    path: source,
    destination: to,
    affected_paths: plan.changes.map((c) => c.path),
    expires_at: new Date(plan.expires).toISOString(),
    saved: false,
    scope:
      "Policy-visible Markdown only. Canvas, Bases, reference-style links and unreadable notes are not repaired. Review outside this scope before approval. Multi-file apply is journaled, not a filesystem transaction.",
  };
}
export async function validateRename(v: Vault, plan: Plan) {
  if (plan.expires < Date.now()) throw Error("Rename plan expired");
  const names = await v.list();
  if (JSON.stringify(names) !== JSON.stringify(Object.keys(plan.revisions)))
    throw Error("Vault file set changed; prepare a new rename plan");
  for (const name of names)
    if ((await v.readWhole(name)).revision !== plan.revisions[name])
      throw Error("Vault changed; prepare a new rename plan");
  for (const c of plan.changes) await v.resolve(c.path, true);
  const to = await v.resolve(plan.to, true);
  try {
    await fs.lstat(to);
    throw Error("Destination already exists");
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
}
export async function applyRename(v: Vault, plan: Plan) {
  await fs.mkdir(v.journal, { recursive: true, mode: 0o700 });
  const captures = path.join(v.journal, "captures");
  await fs.mkdir(captures, { recursive: true, mode: 0o700 });
  const captureLockFile = path.join(captures, "capture.lock");
  const captureLock = await acquireLock(captureLockFile);
  const lockFile = path.join(v.journal, "write.lock");
  let lock: fs.FileHandle | undefined;
  let started = false,
    done = false;
  try {
    lock = await acquireLock(lockFile);
    await validateRename(v, plan);
    // The immutable plan contains exact preimages; fsynced receipt precedes any vault mutation.
    await record(path.join(v.journal, plan.id + "-rename-started.json"), {
      plan_id: plan.id,
      path: plan.path,
      to: plan.to,
    });
    started = true;
    for (const c of [...plan.changes].sort(
      (a, b) => Number(b.path === plan.path) - Number(a.path === plan.path),
    )) {
      if ((await v.readWhole(c.path)).revision !== plan.revisions[c.path])
        throw Error("Concurrent edit during rename; inspect recovery journal");
      const file = await v.resolve(
        c.path === plan.path ? plan.to : c.path,
        true,
      );
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await v.resolve(c.path === plan.path ? plan.to : c.path, true);
      const temp = path.join(path.dirname(file), "." + randomUUID() + ".tmp");
      const h = await fs.open(temp, "wx", 0o600);
      try {
        await h.writeFile(c.content);
        await h.sync();
      } finally {
        await h.close();
      }
      try {
        if (c.path === plan.path) {
          await fs.link(temp, file);
          await fs.unlink(temp);
        } else {
          if ((await v.readWhole(c.path)).revision !== plan.revisions[c.path])
            throw Error("Concurrent edit during rename");
          await fs.rename(temp, file);
        }
      } finally {
        await fs.unlink(temp).catch(() => {});
      }
    }
    if ((await v.readWhole(plan.path)).revision !== plan.revisions[plan.path])
      throw Error("Source changed during rename; inspect recovery journal");
    await fs.unlink(await v.resolve(plan.path, true));
    // Keep idempotent capture receipts pointing at the moved source; never rewrite historical write records.
    for (const name of await fs.readdir(captures).catch((e: any) => {
      if (e.code === "ENOENT") return [];
      throw e;
    })) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(captures, name),
        receipt = JSON.parse(await fs.readFile(file, "utf8"));
      if (receipt.path === plan.path) {
        receipt.path = plan.to;
        const temp = file + "." + plan.id + ".tmp";
        await record(temp, receipt);
        await fs.rename(temp, file);
      }
    }
    const result = {
      path: plan.to,
      previous_path: plan.path,
      saved: true,
      revision: hash(plan.changes.find((c) => c.path === plan.path)!.content),
      updated_links: plan.changes.length - 1,
      recovery_id: plan.id,
      sync: "not-verified",
    };
    await record(
      path.join(v.journal, plan.id + "-rename-completed.json"),
      result,
    );
    done = true;
    return result;
  } finally {
    await lock?.close();
    if (lock && (!started || done)) await fs.unlink(lockFile);
    await captureLock.close();
    await fs.unlink(captureLockFile);
  }
}

/** Offline operator verification only: never guesses or overwrites a partially applied file. */
export async function verifyRenameRecovery(
  v: Vault,
  id: string,
  outcome: "applied" | "not-applied",
) {
  const plan = JSON.parse(await fs.readFile(planFile(v, id), "utf8")) as Plan;
  const applied = outcome === "applied";
  for (const c of plan.changes) {
    const name = applied && c.path === plan.path ? plan.to : c.path;
    const note = await v.readWhole(name);
    if (note.content !== (applied ? c.content : c.before))
      throw Error("Rename recovery mismatch at " + name);
  }
  const absent = await v.resolve(applied ? plan.path : plan.to);
  try {
    await fs.lstat(absent);
    throw Error(
      "Rename recovery requires absent path: " +
        (applied ? plan.path : plan.to),
    );
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
  const captures = path.join(v.journal, "captures");
  for (const name of await fs.readdir(captures).catch((e: any) => {
    if (e.code === "ENOENT") return [];
    throw e;
  })) {
    if (!name.endsWith(".json")) continue;
    const receipt = JSON.parse(
      await fs.readFile(path.join(captures, name), "utf8"),
    );
    if (receipt.path === (applied ? plan.path : plan.to))
      throw Error(
        "Capture receipt still refers to wrong rename path; repair offline before reconciliation",
      );
  }
  return applied
    ? {
        saved: true,
        path: plan.to,
        previous_path: plan.path,
        revision: hash(plan.changes.find((c) => c.path === plan.path)!.content),
        recovery_id: id,
        sync: "not-verified",
      }
    : { saved: false, status: "operator_cancelled" };
}
