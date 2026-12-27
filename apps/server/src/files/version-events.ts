/**
 * "A version was added" for modules (SDK 0.39.0, `onVersionAdded`): every path that stores a file version
 * tells its listeners after the version is committed — uploads, new versions, OpenCDE (headless or page),
 * WebDAV, editors, copies (`afterVersionAdded`), approved review copies into Shared / Published and their
 * archive copies. Connect uses it to send a version to Autodesk right away instead of on the next scan.
 * Listeners run after the caller's work, never block it, and a throw is only logged.
 */
export interface VersionAddedEvent {
  projectId: string;
  folderId: string;
  fileId: string;
  versionId: string;
  /** Version number of the file. */
  version: number;
  name: string;
  /** Which path stored it: "opencde-documents", "webdav", "review_copy", "archive", "autodesk" …; null = upload. */
  via: string | null;
}

export type VersionAddedListener = (event: VersionAddedEvent) => void | Promise<void>;

const listeners = new Set<VersionAddedListener>();

/** Registers a listener; returns the function that removes it. */
export function onVersionAdded(listener: VersionAddedListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells every listener (in the background; errors are logged, never thrown to the caller). */
export function emitVersionAdded(event: VersionAddedEvent): void {
  for (const listener of listeners) {
    Promise.resolve()
      .then(() => listener(event))
      .catch((err: unknown) => console.error(`version-added listener failed (${event.versionId})`, err));
  }
}
