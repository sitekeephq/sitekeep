/**
 * Assets register (#207 P3, docs/features/ASSETS.md): equipment and installed items of a project with code,
 * category, location, status, the model element (IFC GlobalId) and documents. Simple by design: no
 * maintenance plans yet.
 */
export const ASSET_STATUSES = ["planned", "installed", "in_service", "out_of_service", "removed"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_LIMITS = { code: 60, name: 200, category: 120, text: 200, notes: 4000, documents: 20 } as const;

export interface AssetInput {
  code: string;
  name: string;
  category?: string | null;
  status?: AssetStatus;
  locationId?: string | null;
  /** IFC GlobalId of the element in the model (22 characters). */
  modelGuid?: string | null;
  manufacturer?: string | null;
  modelNo?: string | null;
  serialNo?: string | null;
  /** yyyy-mm-dd */
  installedOn?: string | null;
  warrantyUntil?: string | null;
  notes?: string | null;
  /** Project files (documents) linked to the asset. */
  documentFileIds?: string[];
}

export interface AssetDto extends Required<Omit<AssetInput, "documentFileIds">> {
  id: string;
  projectId: string;
  locationName: string | null;
  /** Linked documents the caller can see (others are left out). */
  documents: { fileId: string; name: string }[];
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
  /** The caller may change or delete it (project administrators and its creator). */
  canEdit: boolean;
}
