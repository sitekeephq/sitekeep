/**
 * Saved viewer views and selection sets of the 3D viewer (#207): kept on the server per project,
 * opened by link (`?view=<id>` without `set=`), with one sharing model for both.
 *
 * Who sees one:
 * - `private`: only its owner;
 * - `project`: every project member;
 * - `restricted`: its owner, project admins and the members of the chosen project roles or firms.
 * A view also needs every model version it shows to be visible to the caller (folder permissions),
 * so a link never reveals a model. Only the owner and project admins change or delete one.
 */
import type { IssueViewpoint } from "../core/types.js";

export type ViewerShareVisibility = "private" | "project" | "restricted";
export const VIEWER_SHARE_VISIBILITIES: readonly ViewerShareVisibility[] = ["private", "project", "restricted"];

export interface ViewerShare {
  visibility: ViewerShareVisibility;
  /** Project roles (teams) whose members see it (`restricted`). */
  roleIds: string[];
  /** Firms (companies) whose people in the project see it (`restricted`). */
  companyIds: string[];
}

interface ViewerSavedBase extends ViewerShare {
  id: string;
  projectId: string;
  name: string;
  /** Model versions the item was made on (a view link loads them). */
  versionIds: string[];
  ownerId: string;
  ownerName?: string;
  /** The caller may rename, re-share or delete it (owner or project admin). */
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ViewerSavedViewDto extends ViewerSavedBase {
  /** Camera, visibility, colours, sections and selection; lists leave the snapshot out. */
  viewpoint: IssueViewpoint;
}

export interface ViewerSelectionSetDto extends ViewerSavedBase {
  /** IFC GlobalIds of the elements. */
  guids: string[];
}

export interface ViewerSavedViewInput extends Partial<ViewerShare> {
  name: string;
  viewpoint: IssueViewpoint;
}

export interface ViewerSelectionSetInput extends Partial<ViewerShare> {
  name: string;
  guids: string[];
  versionIds?: string[];
}

export interface ViewerSavedUpdate extends Partial<ViewerShare> {
  name?: string;
}

/** Limits (the server enforces them). */
export const VIEWER_SAVED_LIMITS = { name: 120, guids: 20000, shareTargets: 50 } as const;
