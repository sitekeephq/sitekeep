/**
 * Folder upload: reads the files of a picked folder (`<input webkitdirectory>`) or of folders dropped on the page
 * (`webkitGetAsEntry`) and remembers which sub-folder each file came from, so the structure is rebuilt on upload.
 */

const dirs = new WeakMap<File, string[]>();

/** The folders between the upload target and the file ([] for a plain file). */
export const dirOf = (f: File): string[] => dirs.get(f) ?? [];

/** Most files taken from one drop or pick; the rest is left out and the user is told. */
export const MAX_FOLDER_FILES = 2000;

/** Files the operating system leaves in folders; they are not documents. */
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|\._.*|~\$.*)$/i;

function tag(file: File, dir: string[]): File {
  dirs.set(file, dir);
  return file;
}

export interface Collected {
  files: File[];
  /** More files than MAX_FOLDER_FILES: the extra ones were skipped. */
  truncated: boolean;
  /** Folders that contained no file (not created). */
  hasFolders: boolean;
}

/** Files of an `<input webkitdirectory>`: `webkitRelativePath` is "Folder/Sub/name.pdf". */
export function collectFromInput(list: FileList | File[]): Collected {
  const files: File[] = [];
  let truncated = false;
  let hasFolders = false;
  for (const f of Array.from(list)) {
    if (JUNK.test(f.name)) continue;
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || "";
    const parts = rel.split("/").filter(Boolean);
    const dir = parts.slice(0, -1);
    if (dir.length) hasFolders = true;
    if (files.length >= MAX_FOLDER_FILES) {
      truncated = true;
      continue;
    }
    files.push(tag(f, dir));
  }
  return { files, truncated, hasFolders };
}

interface Entry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?(ok: (f: File) => void, fail: (e: unknown) => void): void;
  createReader?(): { readEntries(ok: (e: Entry[]) => void, fail: (e: unknown) => void): void };
}

/** The entries of a drop, read at once: the data transfer is empty after the event handler returns. */
export function entriesOfDrop(dt: DataTransfer): { entries: Entry[]; plain: File[]; hasDirectory: boolean } {
  const entries: Entry[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file") continue;
    const e = (item as DataTransferItem & { webkitGetAsEntry?(): Entry | null }).webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  return { entries, plain: [...dt.files], hasDirectory: entries.some((e) => e.isDirectory) };
}

const readBatch = (reader: NonNullable<ReturnType<NonNullable<Entry["createReader"]>>>) =>
  new Promise<Entry[]>((ok, fail) => reader.readEntries(ok, fail));
const readFile = (entry: Entry) => new Promise<File>((ok, fail) => entry.file!(ok, fail));

/** Walks dropped entries; folders keep their names as the files' directory path. */
export async function collectFromEntries(entries: Entry[]): Promise<Collected> {
  const files: File[] = [];
  let truncated = false;
  let hasFolders = false;
  async function walk(entry: Entry, dir: string[]): Promise<void> {
    if (entry.isFile) {
      if (JUNK.test(entry.name)) return;
      if (files.length >= MAX_FOLDER_FILES) {
        truncated = true;
        return;
      }
      files.push(tag(await readFile(entry), dir));
    } else if (entry.isDirectory) {
      hasFolders = true;
      const reader = entry.createReader!();
      // readEntries returns the folder in batches (about 100); an empty batch ends it.
      for (;;) {
        const batch = await readBatch(reader);
        if (!batch.length) break;
        for (const child of batch) await walk(child, [...dir, entry.name]);
      }
    }
  }
  for (const e of entries) await walk(e, []);
  return { files, truncated, hasFolders };
}
