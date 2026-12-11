import { loadSettings, type Settings } from "./settings.js";
import { exactSearch } from "./exact-search.js";
import * as fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const revision = (s: string) => createHash("sha256").update(s).digest("hex");
import {
  permitted,
  mayTraverse,
  readOnlyPolicy,
  type Policy,
} from "./policy.js";
import { assertNoteSize } from "./limits.js";
import { acquireLock, NotAppliedError } from "./locks.js";
import { constants } from "node:fs";
export class Vault {
  constructor(
    readonly root: string,
    readonly journal: string,
    readonly policy: Policy = readOnlyPolicy,
    readonly settings: Settings = loadSettings(undefined, root),
  ) {}
  async resolve(name: string, write = false, extension: FileKind = ".md") {
    const parts = name.split("/");
    if (
      path.isAbsolute(name) ||
      name.includes("\\") ||
      parts.some((p) => !p || p === ".." || p.startsWith(".")) ||
      !name.endsWith(extension)
    )
      throw Error(
        extension === ".md"
          ? "Invalid Markdown path"
          : `Invalid ${extension} path`,
      );
    if (write && extension !== ".md")
      throw Error("Only Markdown notes can be written");
    if (!permitted(this.policy, name, write))
      throw Error("Path denied by server policy");
    let current = await fs.realpath(this.root);
    for (const part of parts) {
      current = path.join(current, part);
      try {
        if ((await fs.lstat(current)).isSymbolicLink())
          throw Error("Symlinks are not permitted");
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    return current;
  }
  /** Internal mutation preimage. Never use a partial page as an edit preimage. */
  async readWhole(name: string, extension: FileKind = ".md") {
    const file = await this.resolve(name, false, extension);
    const handle = await fs.open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw Error("Not a regular file");
      if (stat.size > this.settings.limits.note_bytes)
        throw Error(
          "Existing note exceeds configured size limit; use paginated reads. Whole-note edits are unavailable.",
        );
      const buffer = Buffer.alloc(this.settings.limits.note_bytes + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          size,
          buffer.length - size,
          size,
        );
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > this.settings.limits.note_bytes)
        throw Error("Existing note exceeds configured size limit");
      const after = await handle.stat();
      if (
        stat.size !== after.size ||
        stat.mtimeMs !== after.mtimeMs ||
        stat.ctimeMs !== after.ctimeMs ||
        size !== stat.size
      )
        throw Error("Note changed while reading; read again before editing");
      const content = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(buffer.subarray(0, size));
      return { path: name, content, revision: revision(content) };
    } finally {
      await handle.close();
    }
  }
  async read(name: string, offset = 0, expected?: string) {
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw Error("offset must be a nonnegative byte offset");
    if (offset > 0 && !expected)
      throw Error(
        "Continuation requires expected_revision from the first page",
      );
    const file = await this.resolve(name);
    const handle = await fs.open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw Error("Not a regular file");
      if (offset > before.size) throw Error("offset exceeds file size");
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(64 * 1024);
      const page = Buffer.alloc(this.settings.limits.read_page_bytes + 4);
      let position = 0,
        captured = 0;
      while (true) {
        const { bytesRead } = await handle.read(
          buffer,
          0,
          buffer.length,
          position,
        );
        if (!bytesRead) break;
        hash.update(buffer.subarray(0, bytesRead));
        const start = Math.max(offset, position),
          end = Math.min(offset + page.length, position + bytesRead);
        if (end > start) {
          buffer.copy(page, start - offset, start - position, end - position);
          captured += end - start;
        }
        position += bytesRead;
      }
      const after = await handle.stat();
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs ||
        position !== before.size
      )
        throw Error("Note changed while reading; restart at offset 0");
      const rev = hash.digest("hex");
      if (expected && rev !== expected)
        throw Error("Revision conflict: restart at offset 0");
      if (captured && (page[0] & 0xc0) === 0x80)
        throw Error(
          "offset must be a UTF-8 character boundary; use next_offset",
        );
      let length = Math.min(this.settings.limits.read_page_bytes, captured);
      if (captured > length)
        while (length > 0 && (page[length] & 0xc0) === 0x80) length--;
      const content = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(page.subarray(0, length));
      return {
        path: name,
        content,
        revision: rev,
        offset,
        bytes_returned: length,
        total_bytes: position,
        has_more: offset + length < position,
        next_offset: offset + length < position ? offset + length : null,
      };
    } finally {
      await handle.close();
    }
  }
  /** Sorted policy-visible notes, optionally only below one vault-relative directory. */
  async list(directory = "", extension: FileKind = ".md") {
    if (directory) {
      const parts = directory.split("/");
      if (
        path.isAbsolute(directory) ||
        directory.includes("\\") ||
        parts.some((p) => !p || p === ".." || p.startsWith("."))
      )
        throw Error("Invalid directory");
      if (!mayTraverse(this.policy, directory))
        throw Error("Directory denied by server policy");
      let current = await fs.realpath(this.root);
      for (const part of parts) {
        current = path.join(current, part);
        const stat = await fs.lstat(current).catch((e: any) => {
          if (e.code === "ENOENT") return undefined;
          throw e;
        });
        if (!stat) return [];
        if (stat.isSymbolicLink()) throw Error("Symlinks are not permitted");
      }
    }
    const max = this.settings.limits.max_notes;
    const result: string[] = [];
    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await fs.readdir(path.join(this.root, dir), {
          withFileTypes: true,
        });
      } catch (e: any) {
        if (e.code === "ENOENT") return;
        throw e;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const name = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory() && mayTraverse(this.policy, name))
          await walk(name);
        else if (
          entry.isFile() &&
          name.endsWith(extension) &&
          permitted(this.policy, name)
        )
          result.push(name);
        if (result.length > max)
          throw Error(
            `Listing limit exceeded (${max} notes); narrow the directory or read policy, or raise limits.max_notes`,
          );
      }
    };
    await walk(directory);
    return result.sort();
  }
  async search(query: string) {
    return exactSearch(this, query);
  }
  async trash(name: string, expected: string, id: string) {
    const file = await this.resolve(name, true);
    await fs.mkdir(this.journal, { recursive: true, mode: 0o700 });
    const lockPath = path.join(this.journal, "write.lock");
    const lock = await acquireLock(lockPath);
    try {
      const before = await this.readWhole(name);
      if (before.revision !== expected)
        throw new NotAppliedError(
          "Revision conflict: read again before deleting",
        );
      const dir = path.join(this.journal, "trash");
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const backup = await fs.open(path.join(dir, id + ".json"), "wx", 0o600);
      try {
        await backup.writeFile(
          JSON.stringify({ ...before, deletedAt: new Date().toISOString() }),
        );
        await backup.sync();
      } finally {
        await backup.close();
      }
      if ((await this.readWhole(name)).revision !== expected)
        throw new NotAppliedError("Revision conflict");
      await this.resolve(name, true);
      await fs.unlink(file);
      return {
        path: name,
        deleted: true,
        recovery_id: id,
        sync: "not-verified",
      };
    } finally {
      await lock.close();
      await fs.unlink(lockPath);
    }
  }
  async write(
    name: string,
    content: string,
    expected?: string,
    createOnly = false,
  ) {
    assertNoteSize(content, this.settings.limits.note_bytes);
    if (!createOnly && !expected)
      throw Error("Read the note first and supply expected_revision");
    const file = await this.resolve(name, true);
    await fs.mkdir(this.journal, { recursive: true, mode: 0o700 });
    // Exclusive cross-process lock: a crash leaves a lock for manual review, never auto-retry.
    const lockPath = path.join(this.journal, "write.lock");
    const lock = await acquireLock(lockPath);
    let temp: string | undefined;
    try {
      let before = null;
      try {
        before = await this.readWhole(name);
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
      }
      if (createOnly && before)
        throw new NotAppliedError("Note already exists");
      if (!createOnly && (!before || before.revision !== expected))
        throw new NotAppliedError(
          "Revision conflict: read again before editing",
        );
      const id = randomUUID();
      const record = async (suffix: string, value: unknown) => {
        const h = await fs.open(
          path.join(this.journal, `${id}-${suffix}.json`),
          "wx",
          0o600,
        );
        try {
          await h.writeFile(JSON.stringify(value));
          await h.sync();
        } finally {
          await h.close();
        }
      };
      await record("prepared", {
        path: name,
        before,
        content,
        time: new Date().toISOString(),
      });
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await this.resolve(name, true);
      temp = path.join(path.dirname(file), `.${id}.tmp`);
      const h = await fs.open(temp, "wx", 0o600);
      try {
        await h.writeFile(content);
        await h.sync();
      } finally {
        await h.close();
      }
      // Recheck immediately before commit; unrelated external editors do not honor our lock.
      if (createOnly) {
        await fs.link(temp, file).catch((e: any) => {
          if (e.code === "EEXIST")
            throw new NotAppliedError("Note already exists");
          throw e;
        });
        await fs.unlink(temp);
      } else {
        if ((await this.readWhole(name)).revision !== expected)
          throw new NotAppliedError("Revision conflict");
        await fs.rename(temp, file);
      }
      temp = undefined;
      const result = {
        path: name,
        revision: revision(content),
        saved: true,
        sync: "not-verified",
      };
      await record("completed", result);
      return result;
    } finally {
      if (temp) await fs.unlink(temp).catch(() => {});
      await lock.close();
      await fs.unlink(lockPath);
    }
  }
}

/** File types the vault reads. Only Markdown notes are ever written. */
export type FileKind = ".md" | ".canvas" | ".base";
