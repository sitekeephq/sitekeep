/**
 * What the WebDAV view keeps outside the documents (docs/features/WEBDAV.md, "Temporary and system files"):
 *
 * - **Scratch files**: the temporary and system files desktop clients write next to a document (~$Plan.docx,
 *   ~WRL0001.tmp, ._Plan.pdf, .DS_Store, Thumbs.db …) and the empty file Explorer and Finder create before
 *   they write a new one. They never become documents; each user sees only their own, for an hour.
 * - **Set-aside documents**: Word and Excel save by renaming the document to a temporary name, putting the
 *   new content under the old name and deleting the temporary file. The rename only hides the document from
 *   that user for a few minutes (its content stays readable under the temporary name); the new content then
 *   becomes a new version of the same document, so the history is never broken.
 *
 * Kept in memory of this server process: a restart forgets them (the documents themselves are untouched).
 */
import { randomUUID } from "node:crypto";
import type { Storage } from "../core/platform/storage.js";

/** How long a scratch file lives without being written again. */
export const SCRATCH_TTL_MS = 60 * 60 * 1000;
/** How long a document stays set aside for the user who renamed it to a temporary name. */
export const SET_ASIDE_TTL_MS = 5 * 60 * 1000;

const JUNK: RegExp[] = [
  /^~\$/, // Office owner files (~$Plan.docx)
  /^\.~lock\..*#$/, // LibreOffice lock files
  /^\._/, // macOS AppleDouble (._Plan.pdf)
  /^\.DS_Store$/i,
  /^Thumbs\.db$/i,
  /^desktop\.ini$/i,
  /^\.(TemporaryItems|Trashes|fseventsd|Spotlight-V100|metadata_never_index.*|ql_.*|localized|hidden|VolumeIcon\.icns)$/,
  /\.(tmp|temp|swp|swx|wbk)$/i, // ~WRL0001.tmp, ppt1A2B.tmp, Word backups, editor swap files
  /^~.*\.tmp$/i,
  /^[0-9A-F]{8}$/, // Excel writes the new content to an 8-hex-digit name without extension first
];

/** True for the temporary and system files desktop clients write (never stored as documents). */
export function isScratchName(name: string): boolean {
  return JUNK.some((re) => re.test(name));
}

export interface ScratchEntry {
  userId: string;
  projectId: string;
  folderId: string;
  name: string;
  /** Storage key of the content; null = empty. */
  key: string | null;
  size: number;
  sha256: string | null;
  /** False when the key belongs to a document version (never removed with the entry). */
  ownsObject: boolean;
  created: Date;
  modified: Date;
  expires: number;
}

const k = (userId: string, folderId: string, name: string) => `${userId}\u0000${folderId}\u0000${name}`;

export class DavScratch {
  private readonly files = new Map<string, ScratchEntry>();
  private readonly setAside = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly storage: Storage) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep(), 60_000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const e of [...this.files.values()]) await this.drop(e);
  }

  get(userId: string, folderId: string, name: string): ScratchEntry | null {
    const e = this.files.get(k(userId, folderId, name));
    if (!e) return null;
    if (e.expires < Date.now()) {
      void this.drop(e);
      return null;
    }
    return e;
  }

  list(userId: string, folderId: string): ScratchEntry[] {
    const now = Date.now();
    return [...this.files.values()].filter((e) => e.userId === userId && e.folderId === folderId && e.expires >= now);
  }

  /** Stores or replaces an entry (the replaced one's own content is removed). */
  async put(e: Omit<ScratchEntry, "created" | "modified" | "expires"> & { created?: Date }): Promise<ScratchEntry> {
    const old = this.files.get(k(e.userId, e.folderId, e.name));
    const now = new Date();
    const entry: ScratchEntry = { ...e, created: e.created ?? old?.created ?? now, modified: now, expires: now.getTime() + SCRATCH_TTL_MS };
    this.files.set(k(e.userId, e.folderId, e.name), entry);
    if (old && old.ownsObject && old.key && old.key !== entry.key) await this.storage.remove(old.key).catch(() => undefined);
    return entry;
  }

  /** Removes the entry and its own content. */
  async remove(userId: string, folderId: string, name: string): Promise<boolean> {
    const e = this.files.get(k(userId, folderId, name));
    if (!e) return false;
    await this.drop(e);
    return true;
  }

  /** Takes the entry out without removing its content (the content became a document version). */
  take(userId: string, folderId: string, name: string): ScratchEntry | null {
    const e = this.get(userId, folderId, name);
    if (e) this.files.delete(k(userId, folderId, name));
    return e;
  }

  /** Marks a document as renamed away by this user (Word / Excel safe save). */
  setAsideFile(userId: string, fileId: string): void {
    this.setAside.set(`${userId}\u0000${fileId}`, Date.now() + SET_ASIDE_TTL_MS);
  }

  isSetAside(userId: string, fileId: string): boolean {
    const until = this.setAside.get(`${userId}\u0000${fileId}`);
    if (until === undefined) return false;
    if (until < Date.now()) {
      this.setAside.delete(`${userId}\u0000${fileId}`);
      return false;
    }
    return true;
  }

  clearSetAside(userId: string, fileId: string): void {
    this.setAside.delete(`${userId}\u0000${fileId}`);
  }

  async sweep(now = Date.now()): Promise<void> {
    for (const e of [...this.files.values()]) if (e.expires < now) await this.drop(e);
    for (const [key, until] of [...this.setAside]) if (until < now) this.setAside.delete(key);
  }

  private async drop(e: ScratchEntry): Promise<void> {
    if (this.files.get(k(e.userId, e.folderId, e.name)) === e) this.files.delete(k(e.userId, e.folderId, e.name));
    if (e.ownsObject && e.key) await this.storage.remove(e.key).catch(() => undefined);
  }
}

/** A new lock token (RFC 4918 §6.5). */
export const newLockToken = () => `opaquelocktoken:${randomUUID()}`;
