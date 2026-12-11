import * as fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { Vault } from "./vault.js";
import { captureFilename, captureTitle } from "./naming.js";
import { assertNoteSize } from "./limits.js";
import { acquireLock, NotAppliedError } from "./locks.js";
export async function capture(
  vault: Vault,
  title: string,
  content: string,
  requestId: string,
  directory = vault.settings.capture.directory,
  now = () => new Date(),
  template?: CaptureTemplate,
) {
  assertNoteSize(content, vault.settings.limits.note_bytes);
  title = captureTitle(title);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(requestId))
    throw Error(
      "request_id must be a stable 1–80 character identifier; reuse it only for an identical retry",
    );
  if (
    !directory ||
    directory.endsWith("/") ||
    directory.split("/").some((p) => !p || p.startsWith(".")) ||
    directory.includes("\\")
  )
    throw Error("Invalid destination directory");
  const timestamp = now();
  const body = template ? template.render(timestamp) : content;
  assertNoteSize(body, vault.settings.limits.note_bytes);
  const bodyRevision = createHash("sha256").update(body).digest("hex");
  const filename = (ordinal: number) =>
    directory +
    "/" +
    captureFilename(
      title,
      timestamp,
      ordinal,
      vault.settings.capture.timezone,
      directory === vault.settings.capture.directory ||
        directory.startsWith(vault.settings.capture.directory + "/")
        ? vault.settings.capture.filename
        : vault.settings.capture.alternate_filename,
      vault.settings.capture.agent,
    );
  await vault.resolve(filename(1), true);
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        title,
        content,
        directory,
        ...(template ? { template: template.key } : {}),
      }),
    )
    .digest("hex");
  const dir = path.join(vault.journal, "captures");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(dir, "capture.lock");
  const lock = await acquireLock(lockPath);
  const receiptPath = path.join(dir, requestId + ".json");
  try {
    let receipt: any;
    try {
      receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"));
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
    if (receipt) {
      if (receipt.digest !== digest)
        throw Error("request_id already used with different capture content");
      const note = await vault.readWhole(receipt.path).catch((error: any) => {
        if (error.code === "ENOENT")
          throw Error(
            `Previous capture is unresolved at ${receipt.path}; inspect the capture receipt and journal before retrying. No duplicate was created.`,
          );
        throw error;
      });
      if (
        receipt.content_revision
          ? note.revision !== receipt.content_revision
          : note.content !== content
      )
        throw Error("Previous capture changed; read it before retrying");
      return {
        path: receipt.path,
        revision: note.revision,
        saved: true,
        already_exists: true,
        sync: "not-verified",
        time_zone: vault.settings.capture.timezone,
      };
    }
    let selected = "";
    for (let n = 1; n <= 9999; n++) {
      const candidate = filename(n),
        full = await vault.resolve(candidate, true);
      try {
        await fs.lstat(full);
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
        selected = candidate;
        break;
      }
    }
    if (!selected) throw Error("Capture collision limit exceeded");
    // A prepared receipt makes uncertain writes reconcilable without making a duplicate.
    const record = await fs.open(receiptPath, "wx", 0o600);
    try {
      await record.writeFile(
        JSON.stringify({
          digest,
          path: selected,
          created_at: timestamp.toISOString(),
          content_revision: bodyRevision,
        }),
      );
      await record.sync();
    } finally {
      await record.close();
    }
    const result = await vault
      .write(selected, body, undefined, true)
      .catch(async (e) => {
        if (e instanceof NotAppliedError) await fs.unlink(receiptPath);
        throw e;
      });
    return {
      ...result,
      time_zone: vault.settings.capture.timezone,
      created_at: timestamp.toISOString(),
    };
  } finally {
    await lock.close();
    await fs.unlink(lockPath);
  }
}

/** A template applied at capture time; `key` identifies it for idempotent retries. */
export interface CaptureTemplate {
  key: string;
  render: (timestamp: Date) => string;
}
