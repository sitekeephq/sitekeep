import path from "node:path";
import { splitExtension, type FileDto, type FileVersionDto } from "@sitekeep/shared";
import { fileVersions, files } from "../../db/schema.js";
import { readableJobError } from "../../jobs/readable-error.js";
import { DEFAULT_LANGUAGE, currentLanguage, isMsg, render, renderStored, type Msg } from "../../i18n/index.js";
import type { FolderTree } from "../../core/security/access.js";

type FileRow = typeof files.$inferSelect;
type VersionRow = typeof fileVersions.$inferSelect;

export function cleanFileName(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, "/")).trim();
  if (!base || base === "." || base === ".." || /[<>:"|?*\x00-\x1f]/.test(base)) return "";
  return base.normalize("NFC");
}

/**
 * A version comment the system writes (cover / letter PDF, approved copy): key + parameters, shown
 * in the reader's language; the text column holds it in the installation language (#289).
 */
export function versionComment(m: Msg): { comment: string; commentMsg: Msg } {
  return { comment: render(DEFAULT_LANGUAGE, m), commentMsg: m };
}

/** A version's comment in `lang`: a system comment rendered now, a typed one as written. */
export function shownVersionComment(v: Pick<VersionRow, "comment" | "commentMsg">, lang: string = currentLanguage()): string | null {
  return isMsg(v.commentMsg) ? renderStored(lang, v.commentMsg, v.comment ?? "") : v.comment;
}

export function toVersionDto(v: VersionRow, names: Map<string, string>): FileVersionDto {
  return {
    id: v.id,
    fileId: v.fileId,
    version: v.version,
    size: v.size,
    sha256: v.sha256,
    uploadedBy: v.uploadedBy ?? "",
    uploadedByName: v.uploadedBy ? names.get(v.uploadedBy) : undefined,
    uploadedAt: v.uploadedAt.toISOString(),
    comment: shownVersionComment(v),
    derivativeStatus: v.derivativeStatus,
    derivativeError: readableJobError(v.derivativeError),
    ifcSummary: v.ifcSummary,
    ...(v.ifcKey && { ifcAvailable: true }),
    suitabilityCode: v.suitabilityCode ?? null,
    revisionCode: v.revisionCode ?? null,
  };
}

/** With the folder tree the DTO carries the file's effective security class (#279), else only the own one. */
export function toFileDto(f: FileRow, v: VersionRow, names: Map<string, string>, tree?: FolderTree): FileDto {
  return {
    id: f.id,
    folderId: f.folderId,
    name: f.name,
    description: f.description ?? null,
    extension: splitExtension(f.name).extension.toLowerCase(),
    currentVersion: f.currentVersion,
    attributes: f.attributes,
    createdAt: f.createdAt.toISOString(),
    createdBy: f.createdBy ?? "",
    latest: toVersionDto(v, names),
    containerId: f.containerId,
    documentCode: f.documentCode ?? null,
    cdeStatus: f.cdeStatus ?? null,
    ...(tree && tree.byId.has(f.folderId) ? tree.fileClassFields(f) : { securityClassOwn: f.securityClass ?? null }),
  };
}
