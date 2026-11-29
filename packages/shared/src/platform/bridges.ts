/**
 * A bridge between projects (#207 P3, docs/features/PROJECT_BRIDGES.md): a folder or an issue of one project
 * shared read-only into another project. Off by default (system switch); made by someone who administers both
 * projects; revocable from either side; every step audited.
 */
export const BRIDGE_KINDS = ["folder", "issue"] as const;
export type BridgeKind = (typeof BRIDGE_KINDS)[number];

export interface BridgeDto {
  id: string;
  kind: BridgeKind;
  sourceProject: { id: string; code: string; name: string };
  targetProject: { id: string; code: string; name: string };
  /** Folder path or "#12 Title". */
  label: string;
  createdByName?: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface BridgeFileDto {
  fileId: string;
  name: string;
  /** Path below the shared folder ("" = the folder itself). */
  path: string;
  version: number;
  revision: string | null;
  size: number;
  uploadedAt: string;
}

export interface BridgeIssueDto {
  number: number;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
  comments: { author: string; body: string; createdAt: string }[];
}
