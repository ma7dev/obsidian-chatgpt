import * as fs from "node:fs/promises";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { assertNoteSize } from "./limits.js";
import { Vault } from "./vault.js";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
type Change = {
  id: string;
  actor: string;
  secretHash: string;
  path: string;
  action: "edit" | "delete";
  before: string;
  revision: string;
  content?: string;
  expires: number;
};
export class Changes {
  constructor(
    readonly vault: Vault,
    readonly actor: string,
  ) {}
  get dir() {
    return path.join(this.vault.journal, "approvals");
  }
  async propose(
    name: string,
    action: "edit" | "delete",
    expected: string,
    content?: string,
  ) {
    await this.vault.resolve(name, true);
    const before = await this.vault.readWhole(name);
    if (!expected || before.revision !== expected)
      throw Error("Revision conflict: read again before proposing a change");
    if (action === "edit") {
      if (typeof content !== "string") throw Error("Content must be a string");
      assertNoteSize(content, this.vault.settings.limits.note_bytes);
    }
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const id = randomBytes(16).toString("hex"),
      secret = randomBytes(32).toString("base64url");
    const change: Change = {
      id,
      actor: this.actor,
      secretHash: hash(secret),
      path: name,
      action,
      before: before.content,
      revision: expected,
      content,
      expires: Date.now() + 30 * 60 * 1000,
    };
    await fs.writeFile(
      path.join(this.dir, id + ".json"),
      JSON.stringify(change),
      { flag: "wx", mode: 0o600 },
    );
    const preview = {
      id,
      path: name,
      action,
      before: before.content,
      after: content ?? null,
      expires: change.expires,
      status: "pending_approval",
    };
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            id,
            path: name,
            action,
            status: "pending_approval",
            saved: false,
            message:
              "Ask the user to review and approve or reject the card in ChatGPT. No existing note has changed.",
          }),
        },
      ],
      structuredContent: {
        id,
        path: name,
        action,
        expires: change.expires,
        status: "pending_approval",
        saved: false,
      },
      // The host delivers this only to the UI, never model-visible text/structuredContent.
      _meta: { approval: { id, secret }, preview },
    };
  }
  async resolve(id: string, secret: string, approve: boolean) {
    if (!/^[a-f0-9]{32}$/.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(secret))
      throw Error("Invalid approval");
    const file = path.join(this.dir, id + ".json");
    const c: Change = JSON.parse(await fs.readFile(file, "utf8"));
    if (
      c.actor !== this.actor ||
      c.secretHash !== hash(secret) ||
      c.expires < Date.now()
    )
      throw Error("Invalid or expired approval");
    // Claim once before any write. Crashes require inspection, never an automatic retry.
    const claim = await fs.open(
      path.join(this.dir, id + ".claimed"),
      "wx",
      0o600,
    );
    await claim.close();
    if (!approve) {
      await fs.unlink(file);
      return { id, status: "rejected", saved: false };
    }
    let result;
    if (c.action === "edit")
      result = await this.vault.write(c.path, c.content!, c.revision, false);
    else result = await this.vault.trash(c.path, c.revision, id);
    await fs.unlink(file);
    return { id, status: "approved", ...result };
  }
}
