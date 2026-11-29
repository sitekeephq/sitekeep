import type {
  QuickFileDto,
  QuickFileList,
  AttributeDefinition,
  CdeCodeWarningDto,
  AttributeDefinitionDto,
  DocSearchParams,
  SavedSearchDto,
  SavedSearchInput,
  SavedSearchShareDto,
  EffectiveAttributeDto,
  FileDto,
  FileVersionDto,
  DocumentsViewPrefs,
  FolderDto,
  FolderSearchHitDto,
  FolderSettingsDto,
  GrantDto,
  NamingResult,
  NamingStandard,
  SearchFacetsDto,
  SearchNameFieldsDto,
  SearchResultDto,
  SubjectType,
  PermissionLevel,
  TrashDto,
  VersionApprovalDto,
  WhoCanSeeDto,
  ZipRequest,
  SecurityClassDto,
  NamingSuggestionDto,
  SubmittalRegisterDto,
  SuggestFileResultDto,
  VersionDocIntelDto,
  VirtualFolderDto,
} from "@sitekeep/shared";
import { searchParamsToQuery } from "@sitekeep/shared";
import { ApiError, del, get, patch, post, put, request, safeJson } from "../../shared/api/client";

export type FolderWithPath = FolderDto & { path: FolderDto[] };
export type FileDetail = FileDto & {
  versions: FileVersionDto[];
  /** False when the folder permission or the security class (#279) does not allow a download. */
  canDownload?: boolean;
  /** The security class's watermark line (class · person · time); null = none. */
  watermark?: string | null;
};
export type FolderContents = {
  folder: FolderDto;
  folders: FolderDto[];
  files: FileDto[];
  virtualFolders?: VirtualFolderDto[];
};
export interface ExternalDocumentSource {
  id: string;
  projectId: string;
  provider: string;
  externalHubId: string;
  externalProjectId: string;
  name: string;
  metadata: Record<string, unknown>;
  syncedAt: string;
  counts: { folders: number; files: number };
}
export interface ExternalDocumentEntry {
  id: string;
  sourceId: string;
  externalId: string;
  parentExternalId: string | null;
  kind: "folder" | "file";
  name: string;
  path: string;
  versionNumber: number | null;
  webUrl: string | null;
  sourceCreatedAt: string | null;
  sourceModifiedAt: string | null;
  metadata: Record<string, unknown>;
}
export interface ExternalFolderContents {
  source: Omit<ExternalDocumentSource, "counts">;
  current: ExternalDocumentEntry | null;
  entries: ExternalDocumentEntry[];
}
/** A document code held by another document (ISO-3, 409 per file in the upload results). */
export interface DocumentCodeConflict {
  kind: "document_code";
  code: string;
  existingPath: string;
  existingFileId: string | null;
}
/** One file of the pre-upload preview (POST …/upload-preview). */
export interface UploadPreviewRow {
  dir: string[];
  name: string;
  /** The sub-folder does not exist yet: it is created on upload. */
  newFolder: boolean;
  nameErrors: string[];
  invalidName: boolean;
  /** The file exists in the target folder: it becomes this version. */
  nextVersion: number | null;
  requiredAttributes: string[];
  /** Required attributes the existing file does not have yet (all of them for a new file). */
  missingRequired: string[];
}

export interface UploadResult {
  standard: string | null;
  /**
   * `warning`: the document code is held by another document (ISO-3); `warnings`: suitability /
   * revision codes stored although they do not fit the folder's state (ISO-2). Both only when the
   * project does not enforce the rules.
   */
  results: {
    name: string;
    ok: boolean;
    errors: string[];
    fileId?: string;
    version?: number;
    conflict?: DocumentCodeConflict;
    warning?: DocumentCodeConflict;
    warnings?: CdeCodeWarningDto[];
  }[];
}
export interface DocIntelSuggestResult {
  standard: NamingStandard | null;
  aiAvailable: boolean;
  results: SuggestFileResultDto[];
}

export const documentsApi = {
  folder: (projectId: string, folderId: string, signal?: AbortSignal) =>
    get<FolderWithPath>(`/projects/${projectId}/folders/${folderId}`, { signal }),
  contents: (projectId: string, folderId: string, signal?: AbortSignal) =>
    get<FolderContents>(`/projects/${projectId}/folders/${folderId}/contents`, { signal }),
  externalSources: (projectId: string, signal?: AbortSignal) =>
    get<ExternalDocumentSource[]>(`/projects/${projectId}/external-documents/sources`, { signal }),
  externalContents: (projectId: string, sourceId: string, parentId?: string | null, signal?: AbortSignal) => {
    const query = parentId ? `?parentId=${encodeURIComponent(parentId)}` : "";
    return get<ExternalFolderContents>(
      `/projects/${projectId}/external-documents/sources/${sourceId}/contents${query}`,
      { signal },
    );
  },
  folderSearch: (projectId: string, q: string, opts: { upload?: boolean; limit?: number } = {}, signal?: AbortSignal) =>
    get<{ folders: FolderSearchHitDto[]; total: number }>(
      `/projects/${projectId}/folders/search?q=${encodeURIComponent(q)}${opts.upload ? "&upload=1" : ""}${opts.limit ? `&limit=${opts.limit}` : ""}`,
      { signal },
    ),
  viewPrefs: (signal?: AbortSignal) => get<DocumentsViewPrefs>("/me/documents-view", { signal }),
  saveViewPrefs: (prefs: DocumentsViewPrefs) => put<DocumentsViewPrefs>("/me/documents-view", prefs),
  materializeFolder: (projectId: string, folderId: string, path: string[]) =>
    post<{ folder: FolderDto; created: string[] }>(`/projects/${projectId}/folders/${folderId}/materialize`, { path }),
  createFolder: (projectId: string, parentId: string, name: string) =>
    post<FolderDto>(`/projects/${projectId}/folders`, { parentId, name }),
  updateFolder: (
    projectId: string,
    folderId: string,
    input: Partial<Pick<FolderDto, "name" | "description" | "state" | "namingStandardId" | "namingMode">> & { securityClass?: string | null },
  ) => patch<FolderDto>(`/projects/${projectId}/folders/${folderId}`, input),
  /** Security classes of the project (ISO 19650-5, #279). */
  securityClasses: (projectId: string) => get<SecurityClassDto[]>(`/projects/${projectId}/security-classes`),
  saveSecurityClasses: (projectId: string, classes: SecurityClassDto[]) =>
    put<SecurityClassDto[]>(`/projects/${projectId}/security-classes`, { classes }),
  deleteFolder: (projectId: string, folderId: string) =>
    del(`/projects/${projectId}/folders/${folderId}`),
  permissions: (projectId: string, folderId: string) =>
    get<GrantDto[]>(`/projects/${projectId}/folders/${folderId}/permissions`),
  setPermissions: (
    projectId: string,
    folderId: string,
    entries: { subjectType: SubjectType; subjectId: string; level: PermissionLevel }[],
    mode: "add" | "replace",
    /** Exception grant outside the owning task team of a WIP folder (ISO-5). */
    reason?: string,
  ) =>
    put<{ results: { subjectId: string; status: string }[]; grants: GrantDto[] }>(
      `/projects/${projectId}/folders/${folderId}/permissions`,
      { entries, mode, ...(reason ? { reason } : {}) },
    ),
  whoCanSee: (projectId: string, folderId: string, fileId?: string) =>
    get<WhoCanSeeDto>(
      `/projects/${projectId}/folders/${folderId}/who-can-see${fileId ? `?fileId=${fileId}` : ""}`,
    ),
  validateNames: (projectId: string, folderId: string, names: string[]) =>
    post<{ standard: string | null; results: (NamingResult & { name: string })[] }>(
      `/projects/${projectId}/naming/validate`,
      { folderId, names },
    ),
  uploadPreview: (projectId: string, folderId: string, items: { dir: string[]; name: string }[]) =>
    post<{ standards: string[]; results: UploadPreviewRow[] }>(`/projects/${projectId}/folders/${folderId}/upload-preview`, { items }),
  ensurePath: (projectId: string, folderId: string, paths: string[][]) =>
    post<{ folders: { path: string[]; id: string }[]; created: number }>(`/projects/${projectId}/folders/${folderId}/ensure-path`, { paths }),
  upload: (
    projectId: string,
    folderId: string,
    files: File[],
    comment?: string,
    attributes?: Record<string, string>,
    /** ISO 19650 codes of the new versions (checked against the folder's state). */
    codes?: { suitabilityCode?: string | null; revisionCode?: string | null },
  ) => {
    const form = new FormData();
    if (comment) form.append("comment", comment);
    if (attributes && Object.keys(attributes).length) form.append("attributes", JSON.stringify(attributes));
    if (codes?.suitabilityCode) form.append("suitabilityCode", codes.suitabilityCode);
    if (codes?.revisionCode) form.append("revisionCode", codes.revisionCode);
    for (const file of files) form.append("file", file, file.name);
    return request<UploadResult>("POST", `/projects/${projectId}/folders/${folderId}/files`, form);
  },
  file: (projectId: string, fileId: string, signal?: AbortSignal) =>
    get<FileDetail>(`/projects/${projectId}/files/${fileId}`, { signal }),
  updateFile: (
    projectId: string,
    fileId: string,
    input: { name?: string; folderId?: string; attributes?: Record<string, string>; description?: string | null; securityClass?: string | null },
  ) => patch<FileDto>(`/projects/${projectId}/files/${fileId}`, input),
  copyFile: (projectId: string, fileId: string, input: { folderId: string; name?: string }) =>
    post<FileDto>(`/projects/${projectId}/files/${fileId}/copy`, input),
  deleteFile: (projectId: string, fileId: string) =>
    del(`/projects/${projectId}/files/${fileId}`),
  downloadUrl: (projectId: string, versionId: string) =>
    `/api/v1/projects/${projectId}/versions/${versionId}/download`,
  /** The IFC a module converted the version to (Revit .rvt); only when `ifcAvailable`. */
  ifcDownloadUrl: (projectId: string, versionId: string) =>
    `/api/v1/projects/${projectId}/versions/${versionId}/ifc`,
  /** Project administrators: convert a version of a converted model (.rvt) again. */
  convertAgain: (projectId: string, versionId: string) =>
    post<{ queued: number }>(`/projects/${projectId}/versions/${versionId}/convert-again`),
  /** Project administrators: convert every failed model version of the project again. */
  retryFailedConversions: (projectId: string) =>
    post<{ queued: number }>(`/projects/${projectId}/model-conversions/retry-failed`),
  /** Quick access (#207 P2): favourites, recently opened, shared with me. */
  quickFiles: (projectId: string, list: QuickFileList, signal?: AbortSignal) =>
    get<QuickFileDto[]>(`/projects/${projectId}/quick-files/${list}`, { signal }),
  favouriteIds: (projectId: string) => get<string[]>(`/projects/${projectId}/favourites`),
  setFavourite: (projectId: string, fileId: string, on: boolean) =>
    on ? put<{ favourite: boolean }>(`/projects/${projectId}/files/${fileId}/favourite`, {}) : del(`/projects/${projectId}/files/${fileId}/favourite`),
  /** Makes an older version current again: a new version with its content. */
  promoteVersion: (projectId: string, fileId: string, versionId: string, comment?: string) =>
    post<{ fileId: string; version: number; versionId: string }>(`/projects/${projectId}/files/${fileId}/versions/${versionId}/promote`, comment ? { comment } : {}),
  /** Documents switches of the project (free-form attributes on or off). */
  documentSettings: (projectId: string) => get<{ freeAttributes: boolean }>(`/projects/${projectId}/document-settings`),
  setDocumentSettings: (projectId: string, settings: { freeAttributes?: boolean }) =>
    put<{ freeAttributes: boolean }>(`/projects/${projectId}/document-settings`, settings),
  attributeDefinitions: (projectId: string) =>
    get<AttributeDefinitionDto[]>(`/projects/${projectId}/attribute-definitions`),
  createAttributeDefinition: (projectId: string, definition: AttributeDefinition) =>
    post<AttributeDefinitionDto>(`/projects/${projectId}/attribute-definitions`, definition),
  updateAttributeDefinition: (
    projectId: string,
    definitionId: string,
    definition: Partial<AttributeDefinition>,
  ) =>
    patch<AttributeDefinitionDto>(
      `/projects/${projectId}/attribute-definitions/${definitionId}`,
      definition,
    ),
  deleteAttributeDefinition: (projectId: string, definitionId: string) =>
    del(`/projects/${projectId}/attribute-definitions/${definitionId}`),
  folderAttributes: (projectId: string, folderId: string, signal?: AbortSignal) =>
    get<EffectiveAttributeDto[]>(
      `/projects/${projectId}/folders/${folderId}/attribute-definitions`,
      { signal },
    ),
  setFolderAttributes: (projectId: string, folderId: string, definitionIds: string[]) =>
    put<EffectiveAttributeDto[]>(
      `/projects/${projectId}/folders/${folderId}/attribute-bindings`,
      { definitionIds },
    ),
  /** Document search (docs/features/DOCUMENT_SEARCH.md). `ext` may be "pdf,dwg"; `attrs` are attribute filters. */
  search: (
    projectId: string,
    params: Omit<DocSearchParams, "ext"> & { ext?: string | string[] },
    signal?: AbortSignal,
  ) => {
    const ext = typeof params.ext === "string" ? params.ext.split(",").map((e) => e.trim()).filter(Boolean) : params.ext;
    const query = searchParamsToQuery({ ...params, ext });
    return get<SearchResultDto>(`/projects/${projectId}/search?${query.toString()}`, { signal });
  },
  /** Counts beside the panel's filters and the number of files the search gives (#191). */
  searchFacets: (projectId: string, params: DocSearchParams, signal?: AbortSignal) => {
    const { offset: _o, limit: _l, sort: _s, dir: _d, ...rest } = params;
    return get<SearchFacetsDto>(`/projects/${projectId}/search/facets?${searchParamsToQuery(rest).toString()}`, { signal });
  },
  /** Naming standard fields the search can filter by (#191 B7). */
  searchNameFields: (projectId: string, signal?: AbortSignal) => get<SearchNameFieldsDto>(`/projects/${projectId}/search/name-fields`, { signal }),
  savedSearches: (projectId: string) => get<SavedSearchDto[]>(`/projects/${projectId}/saved-searches`),
  createSavedSearch: (projectId: string, input: SavedSearchInput) =>
    post<SavedSearchDto>(`/projects/${projectId}/saved-searches`, input),
  updateSavedSearch: (projectId: string, id: string, input: Partial<SavedSearchInput>) =>
    patch<SavedSearchDto>(`/projects/${projectId}/saved-searches/${id}`, input),
  deleteSavedSearch: (projectId: string, id: string) => del(`/projects/${projectId}/saved-searches/${id}`),
  shareSavedSearch: (projectId: string, id: string, shares: Pick<SavedSearchShareDto, "subjectType" | "subjectId">[]) =>
    put<SavedSearchDto>(`/projects/${projectId}/saved-searches/${id}/shares`, { shares }),
  trash: (projectId: string) => get<TrashDto>(`/projects/${projectId}/trash`),
  restoreFile: (projectId: string, fileId: string, name?: string) =>
    post<{ ok: true; name: string; folderId: string }>(
      `/projects/${projectId}/trash/files/${fileId}/restore`,
      name ? { name } : {},
    ),
  restoreFolder: (projectId: string, folderId: string, name?: string) =>
    post<{ ok: true; name: string; folders: number; files: number }>(
      `/projects/${projectId}/trash/folders/${folderId}/restore`,
      name ? { name } : {},
    ),
  purgeFile: (projectId: string, fileId: string) =>
    del<{ versions: number; removedObjects: number }>(
      `/projects/${projectId}/trash/files/${fileId}`,
    ),
  purgeFolder: (projectId: string, folderId: string) =>
    del<{ folders: number; files: number; removedObjects: number }>(
      `/projects/${projectId}/trash/folders/${folderId}`,
    ),
  folderApprovals: (projectId: string, folderId: string, signal?: AbortSignal) =>
    get<VersionApprovalDto[]>(`/projects/${projectId}/folders/${folderId}/approvals`, { signal }),
  fileApprovals: (projectId: string, fileId: string, signal?: AbortSignal) =>
    get<VersionApprovalDto[]>(`/projects/${projectId}/files/${fileId}/approvals`, { signal }),
  folderSettings: (projectId: string, folderId: string, signal?: AbortSignal) =>
    get<FolderSettingsDto>(`/projects/${projectId}/folders/${folderId}/settings`, { signal }),
  updateFolderSettings: (
    projectId: string,
    folderId: string,
    input: { requireApprovedReview: boolean },
  ) => put<FolderSettingsDto>(`/projects/${projectId}/folders/${folderId}/settings`, input),
  docIntelSuggest: (projectId: string, folderId: string, files: File[], ai = false) => {
    const form = new FormData();
    for (const file of files) form.append("file", file, file.name);
    return request<DocIntelSuggestResult>(
      "POST",
      `/projects/${projectId}/docintel/suggest?folderId=${folderId}${ai ? "&ai=1" : ""}`,
      form,
    );
  },
  versionDocIntel: (projectId: string, versionId: string, signal?: AbortSignal) =>
    get<VersionDocIntelDto>(`/projects/${projectId}/versions/${versionId}/docintel`, { signal }),
  reExtract: (projectId: string, versionId: string) =>
    post<{ status: string }>(`/projects/${projectId}/versions/${versionId}/docintel/extract`),
  versionSuggest: (projectId: string, versionId: string, ai: boolean) =>
    post<NamingSuggestionDto>(
      `/projects/${projectId}/versions/${versionId}/docintel/suggest`,
      { ai },
    ),
  buildSpecRegister: (projectId: string, versionId: string, ai = false) =>
    post<SubmittalRegisterDto>(`/projects/${projectId}/docintel/spec-register`, {
      versionId,
      ai,
    }),
  downloadZip: async (projectId: string, input: ZipRequest, name?: string) => {
    const query = new URLSearchParams();
    if (input.fileIds?.length) query.set("fileIds", input.fileIds.join(","));
    if (input.folderIds?.length) query.set("folderIds", input.folderIds.join(","));
    if (input.versionIds?.length) query.set("versionIds", input.versionIds.join(","));
    if (name) query.set("name", name);
    const url = `/api/v1/projects/${projectId}/download-zip?${query.toString()}`;
    if (url.length < 6000) {
      const anchor = document.createElement("a");
      anchor.href = url;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      return;
    }
    const response = await fetch(`/api/v1/projects/${projectId}/download-zip`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...input, name }),
    });
    if (!response.ok) {
      const data = safeJson(await response.text()) as { message?: string } | null;
      throw new ApiError(response.status, data?.message ?? `HTTP ${response.status}`, data);
    }
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${name ?? "dosyalar"}.zip`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  },
};
