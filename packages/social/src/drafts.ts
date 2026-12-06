// Drafts, kept as files in this client's folder only (another client's drafts are in another
// folder, so a draft id from one client is never found for another). A draft holds what will
// be posted, where, and copies of its pictures; publishing marks each account done.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { SocialError } from "./types.js";
import type { DraftImage } from "./media.js";

export interface DraftTarget {
  account: string;
  /** "Facebook Acme Windows", for messages. */
  label: string;
  status: "draft" | "published" | "failed";
  /** After publishing: the post's id and link (or why it failed). */
  postId?: string;
  link?: string;
  error?: string;
}

export interface Draft {
  id: string;
  createdAt: number;
  text: string;
  link?: string;
  images: DraftImage[];
  /** Facebook only: when it goes out (ms since 1970). */
  publishAt?: number;
  targets: DraftTarget[];
}

export const DRAFT_ID_PATTERN = "^d_[A-Za-z0-9_-]{8,40}$";
/** Drafts are cleared away after this long. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export class Drafts {
  constructor(private readonly dir: string) {}

  private root(): string {
    if (!this.dir) throw new SocialError("Drafts can't be saved: this connection has no folder for them. Update the app that runs it.");
    return path.join(this.dir, "drafts");
  }

  folder(id: string): string {
    return path.join(this.root(), id);
  }

  newId(): string {
    return `d_${randomBytes(9).toString("base64url")}`;
  }

  save(draft: Draft): void {
    const folder = this.folder(draft.id);
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, "draft.json");
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(draft, null, 1));
    fs.renameSync(tmp, file);
  }

  load(id: string): Draft {
    if (!new RegExp(DRAFT_ID_PATTERN).test(id)) throw new SocialError(`"${id}" isn't a draft id. Use the draft_id create_draft_post gave.`);
    try {
      return JSON.parse(fs.readFileSync(path.join(this.folder(id), "draft.json"), "utf8")) as Draft;
    } catch {
      throw new SocialError(`There's no draft ${id} for this client. Make one with create_draft_post first.`);
    }
  }

  /** Throws away a draft that was never saved (its copied pictures). Never fails. */
  discard(id: string): void {
    try {
      fs.rmSync(this.folder(id), { recursive: true, force: true });
    } catch {
      // nothing to remove
    }
  }

  /** Removes a draft's pictures once everything is published (the record stays, so it isn't posted twice). */
  dropImages(draft: Draft): void {
    const folder = this.folder(draft.id);
    for (const img of draft.images) if (img.file) fs.rmSync(path.join(folder, img.file), { force: true });
  }

  /** Clears drafts older than 30 days. Never fails. */
  prune(now: number): void {
    try {
      for (const name of fs.readdirSync(this.root())) {
        const folder = path.join(this.root(), name);
        const stat = fs.statSync(folder);
        if (now - stat.mtimeMs > KEEP_MS) fs.rmSync(folder, { recursive: true, force: true });
      }
    } catch {
      // nothing saved yet
    }
  }
}
