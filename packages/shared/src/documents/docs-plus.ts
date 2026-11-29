/** DTOs for the recycle bin, search and bulk download (Sprint B). */
import type { FileDto } from "../core/types.js";

export interface TrashFolderDto {
  id: string;
  name: string;
  parentId: string | null;
  /** Original location, e.g. "Proje Dosyaları / 01-WIP (Çalışmada)". */
  path: string;
  deletedAt: string;
  deletedBy: string | null;
  deletedByName?: string;
  /** Subfolders and files that were deleted together with this folder. */
  folderCount: number;
  fileCount: number;
  /** False when the parent folder is deleted too (restore the parent first). */
  parentAlive: boolean;
}

export interface TrashFileDto {
  id: string;
  name: string;
  folderId: string;
  path: string;
  currentVersion: number;
  size: number;
  deletedAt: string;
  deletedBy: string | null;
  deletedByName?: string;
  /** False when the folder is deleted too (restore the folder first). */
  folderAlive: boolean;
}

export interface TrashDto {
  folders: TrashFolderDto[];
  files: TrashFileDto[];
}

/** Where a search hit matched: the file name, an attribute value or the file's text. */
export type SearchMatchPlace = "name" | "attribute" | "content";

export interface SearchHitDto extends FileDto {
  folderPath: string;
  /** Matched inside the file's text (office, sheet, drawing, PDF): a short clean excerpt around the match. */
  snippet?: string;
  /** PDF page of the excerpt (1-based), when the match is in a PDF's text. */
  page?: number;
  /** The excerpt's text was read by OCR from a scanned page (#191 B8): shown with an "OCR" badge. */
  ocr?: boolean;
  /** Where the query matched (empty for a search with filters only). */
  matchedIn?: SearchMatchPlace[];
  /** Recycle bin search: when the file was deleted. */
  deletedAt?: string;
  /**
   * "Group by document code" (`group=1`): the other matching files of the same document (the DWG of
   * a PDF), listed under this one, the best match.
   */
  siblings?: SearchSiblingDto[];
}

/** Another format of a grouped search result (same document code or the same name without extension). */
export interface SearchSiblingDto {
  id: string;
  name: string;
  versionId: string;
  folderId: string;
  folderPath: string;
}

/** OCR of a scanned PDF version for search (#191 B8). */
export type PdfOcrStatus = "queued" | "done" | "partial" | "skipped" | "failed";

/** `GET /projects/:pid/search/ocr`: OCR state of the project's PDFs (project administrators). */
export interface PdfOcrSummaryDto {
  /** Versions by OCR status. */
  counts: Partial<Record<PdfOcrStatus, number>>;
  /** Pages read by OCR in all. */
  pages: number;
  /** The installation runs OCR (server switch and the administrators' switch). */
  enabled: boolean;
  /** Limits per file: scanned pages read, file size (MB), time (seconds). */
  limits: { pages: number; megabytes: number; seconds: number };
}

export interface SearchResultDto {
  results: SearchHitDto[];
  /** True when more files matched than were returned (another page exists). */
  truncated: boolean;
  /** Number of files that matched (all pages). */
  total?: number;
  offset?: number;
  limit?: number;
  /** Terms to highlight (the positive terms of the query). */
  terms?: string[];
}

export interface ZipRequest {
  fileIds?: string[];
  folderIds?: string[];
  versionIds?: string[];
}

/** Name of the report added to a zip when some requested files were left out. */
export const ZIP_MISSING_FILE = "_eksikler.txt";

/** Quick access lists in Documents (#207 P2): favourites, recently opened, shared with me. */
export type QuickFileList = "favourites" | "recent" | "shared";

export interface QuickFileDto {
  id: string;
  name: string;
  folderId: string;
  /** "Proje / 01 WIP / Mimari" */
  folderPath: string;
  version: number;
  /** The current version (to open it in a viewer). */
  versionId: string;
  /** Added to favourites, last opened, or sent (shared). */
  at: string;
  favourite: boolean;
  /** Shared: number of the work it came with ("DEMO-TRN-0004"). */
  via?: string;
}
