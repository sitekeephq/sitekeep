/**
 * One way to store a new file version, shared by the upload route and the WOPI editors
 * (PutFile): the same permission, folder gate, naming and attribute rules, the same jobs
 * (IFC, title block, previews and search text) and the same audit entries.
 */
import { and, eq, gt, isNull } from "drizzle-orm";
import { can, splitExtension, validateAttributes, validateName, type AttributeDefinition } from "@sitekeep/shared";
import type { FolderTree, ProjectAccess } from "../core/security/access.js";
import { audit } from "../core/platform/audit.js";
import type { Db } from "../db/index.js";
import { fileVersions, files, users, wopiLocks } from "../db/schema.js";
import { badRequest, conflict, forbidden } from "../core/platform/http.js";
import { DEFAULT_LANGUAGE, msg, render, type Msg } from "../i18n/index.js";
import type { JobQueue } from "../jobs/queue.js";
import { queuePreviewsFor } from "../previews/service.js";
import { queueSheetsFor } from "../sheets/service.js";
import type { StoredObject } from "../core/platform/storage.js";
import { effectiveDefinitions } from "../modules/documents/attributes.js";
import { standardForFolder } from "../modules/documents/naming-routes.js";
import { GATE_MESSAGE, folderGate } from "../workflow/service.js";
import { checkCodes, checkDocumentCode, checkUpload, type CdeCodes, type CdeWriteSource } from "../cde/guards.js";
import { registerNewFileCode } from "../cde/document-code.js";
import { isModelFile } from "./model-formats.js";
import { acceptedLegacyCodes, type CheckedCodes, type CodeWarning } from "../cde/codes.js";
import { queueAutoReviews, uploadEvent } from "../workflow/auto-review.js";
import { emitVersionAdded } from "./version-events.js";

export type FileRow = typeof files.$inferSelect;
export type VersionRow = typeof fileVersions.$inferSelect;

export interface AddVersionOptions {
  /** WOPI PutFile has already checked its own lock. */
  ignoreEditLock?: boolean;
  /** Language of the uploader (validation messages). */
  lang?: string;
  /** Which write path stores the version (CDE guards, docs/features/CDE_STATES.md); default "upload". */
  source?: CdeWriteSource;
  /** ISO 19650 codes of the new version (suitability, revision); checked by the CDE guards. */
  codes?: Partial<CdeCodes>;
  /** The comment as key + parameters when the system writes it (shown in the reader's language); `comment` holds it in the installation's. */
  commentMsg?: Msg | null;
}

/** The active editor lock of a file (WOPI), or null. */
export async function activeEditLock(db: Db, fileId: string) {
  const [row] = await db
    .select({ lock: wopiLocks, userName: users.name })
    .from(wopiLocks)
    .leftJoin(users, eq(users.id, wopiLocks.userId))
    .where(and(eq(wopiLocks.fileId, fileId), gt(wopiLocks.expiresAt, new Date())));
  return row ? { ...row.lock, userName: row.userName } : null;
}

export async function addVersion(
  db: Db,
  a: ProjectAccess,
  folderId: string,
  name: string,
  obj: StoredObject,
  comment: string | null,
  attributes: Record<string, string>,
  canEdit: boolean,
  defs: readonly AttributeDefinition[] = [],
  opts: AddVersionOptions = {},
): Promise<{ file: FileRow; version: VersionRow; codeWarnings?: CodeWarning[] }> {
  const requireAttributes = (values: Record<string, string>) => {
    const missing = validateAttributes(
      defs.filter((d) => d.required),
      values,
      { lang: opts.lang ?? DEFAULT_LANGUAGE },
    );
    if (missing.length) throw badRequest(missing.map((e) => e.message).join(" "), missing);
  };
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(files)
      .where(and(eq(files.folderId, folderId), eq(files.name, name), isNull(files.deletedAt)));
    const derivativeStatus = isModelFile(name) ? "pending" : "none";
    // CDE guards (refusals only when the project enforces the ISO 19650 rules): state, codes, document code.
    const txDb = tx as unknown as Db;
    const guard = { projectId: a.project.id, access: a, source: opts.source ?? "upload", lang: opts.lang } as const;
    await checkUpload(txDb, { ...guard, folderId, name, existingFileId: existing?.id ?? null });
    let previous: CdeCodes | null = null;
    if (existing) {
      const [current] = await tx
        .select({ suitabilityCode: fileVersions.suitabilityCode, revisionCode: fileVersions.revisionCode })
        .from(fileVersions)
        .where(and(eq(fileVersions.fileId, existing.id), eq(fileVersions.version, existing.currentVersion)));
      previous = current ?? null;
    }
    // Codes: the ones asked for, else the legacy attributes ("Uygunluk", "Revizyon") that fit.
    const asked = Object.fromEntries(Object.entries(opts.codes ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== ""));
    const legacy = await acceptedLegacyCodes(txDb, { projectId: a.project.id, folderId }, attributes);
    const checked = (await checkCodes(txDb, { ...guard, folderId, fileId: existing?.id ?? null, requested: { ...legacy, ...asked }, previous })) as Partial<CheckedCodes>;
    // Codes that do not fit the state of a project that does not enforce the rules: kept, warned about.
    const codeWarnings = checked.warnings ?? [];
    const codes: CdeCodes = { suitabilityCode: checked.suitabilityCode ?? null, revisionCode: checked.revisionCode ?? null };
    const codeColumns =
      codes.suitabilityCode || codes.revisionCode ? { ...codes, codesSetBy: a.user.id, codesSetAt: new Date() } : {};
    const { documentCode, nameFields } = await checkDocumentCode(txDb, {
      ...guard,
      folderId,
      name,
      fileId: existing?.id ?? null,
      containerId: existing?.containerId ?? null,
    });
    if (existing) {
      if (!canEdit && existing.createdBy !== a.user.id)
        throw forbidden(msg("files:errors.noNewVersionPermission"));
      if (!opts.ignoreEditLock) {
        const lock = await activeEditLock(tx as unknown as Db, existing.id);
        if (lock)
          throw conflict(
            lock.userName ? msg("files:errors.editLocked", { name: lock.userName }) : msg("files:errors.editLockedUnknown"),
          );
      }
      requireAttributes({ ...existing.attributes, ...attributes });
      const next = existing.currentVersion + 1;
      const [version] = await tx
        .insert(fileVersions)
        .values({
          fileId: existing.id,
          version: next,
          storageKey: obj.key,
          size: obj.size,
          sha256: obj.sha256,
          uploadedBy: a.user.id,
          comment,
          commentMsg: opts.commentMsg ?? null,
          derivativeStatus,
          ...codeColumns,
        })
        .returning();
      const [file] = await tx
        .update(files)
        .set({
          currentVersion: next,
          attributes: { ...existing.attributes, ...attributes },
          ...(documentCode ? { documentCode } : {}),
          ...(existing.nameFields === null ? { nameFields } : {}),
          // ISO-1 (D-2): a returned WIP document is being worked on again.
          ...(existing.cdeStatus === "returned" ? { cdeStatus: null } : {}),
        })
        .where(eq(files.id, existing.id))
        .returning();
      return { file: file!, version: version!, codeWarnings };
    }
    requireAttributes(attributes);
    const [inserted] = await tx
      .insert(files)
      .values({ projectId: a.project.id, folderId, name, attributes, createdBy: a.user.id, documentCode, nameFields })
      .returning();
    // A new container registers its code (a rendition joins the container that holds it).
    const file = await registerNewFileCode(txDb, inserted!, guard.source, a.principal);
    const [version] = await tx
      .insert(fileVersions)
      .values({
        fileId: file.id,
        version: 1,
        storageKey: obj.key,
        size: obj.size,
        sha256: obj.sha256,
        uploadedBy: a.user.id,
        comment,
        commentMsg: opts.commentMsg ?? null,
        derivativeStatus,
        ...codeColumns,
      })
      .returning();
    return { file, version: version!, codeWarnings };
  });
}

/**
 * Background work for a stored version: IFC derivative, title block check (PDF), drawing sheets,
 * viewer previews and search text. Also used by the project restore (portability/import.ts).
 */
export async function queueVersionWork(db: Db, jobs: JobQueue, name: string, versionId: string, opts: { background?: boolean } = {}): Promise<void> {
  const ext = splitExtension(name).extension.toLowerCase();
  // A bulk import's work waits behind the jobs people start (payload.background, jobs/queue.ts).
  const bg = opts.background ? { background: true } : {};
  if (isModelFile(name)) await jobs.enqueue("ifc_to_frag", { versionId, ...bg });
  // Title block and revision check (document intelligence), in the background.
  if (ext === "pdf") await jobs.enqueue("docintel_extract", { versionId, ...bg });
  // Drawing sheets (FP-2): PDF/DWG/DXF in the folders of the sheet settings.
  await queueSheetsFor(jobs, versionId, name, bg);
  // In-browser viewers: office PDF, sheet JSON, DXF, search text.
  await queuePreviewsFor(db, jobs, versionId, name, bg);
}

/**
 * Background work and audit after a version was stored: IFC derivative, title block check
 * (PDF), viewer previews and search text (see shared/viewers.ts), and the automatic review
 * rules of the folder (#213; not for Forma Sync imports and editor autosaves).
 */
export async function afterVersionAdded(
  db: Db,
  jobs: JobQueue,
  a: ProjectAccess,
  r: { file: FileRow; version: VersionRow },
  details: Record<string, unknown> = {},
): Promise<void> {
  const name = r.file.name;
  // Autodesk imports come in batches (one job per selected file): their work runs after an upload's.
  await queueVersionWork(db, jobs, name, r.version.id, { background: details.via === "autodesk" });
  await audit(db, {
    projectId: a.project.id,
    userId: a.user.id,
    action: r.version.version === 1 ? "file.uploaded" : "file.version_added",
    targetType: "file",
    targetId: r.file.id,
    details: {
      name,
      version: r.version.version,
      size: r.version.size,
      folderId: r.file.folderId,
      // ISO 19650 codes of the version, when it has any.
      ...(r.version.suitabilityCode || r.version.revisionCode ? { suitabilityCode: r.version.suitabilityCode, revisionCode: r.version.revisionCode } : {}),
      ...details,
    },
  });
  emitVersionAdded({
    projectId: a.project.id,
    folderId: r.file.folderId,
    fileId: r.file.id,
    versionId: r.version.id,
    version: r.version.version,
    name,
    via: typeof details.via === "string" ? details.via : null,
  });
  await queueAutoReviews(db, jobs, {
    projectId: a.project.id,
    folderId: r.file.folderId,
    fileId: r.file.id,
    versionId: r.version.id,
    event: uploadEvent(r.version.version, details),
    actorId: a.user.id,
    via: typeof details.via === "string" ? details.via : null,
    autosave: details.autosave === true,
  });
}

/**
 * Why the caller may not store a new version of an existing file, or null when they may.
 * The same rules as the upload route: upload right on the folder, the folder gate (approved
 * reviews only), the naming standard, edit right or own file, required attributes.
 * `lang`: the language of the returned text (the reader's; default: the installation's).
 */
export async function newVersionBlocker(
  db: Db,
  tree: FolderTree,
  a: ProjectAccess,
  file: FileRow,
  lang: string = DEFAULT_LANGUAGE,
): Promise<string | null> {
  const perm = tree.permission(a.principal, file.folderId);
  // Security class (#279): no new version of a file whose class hides it from the caller.
  if (!perm.canUpload || tree.fileRestricted(a.principal, file, "hideFromOthers")) return render(lang, msg("files:errors.noUploadPermission"));
  if (!can(perm.level, "edit") && file.createdBy !== a.user.id) return render(lang, msg("files:errors.noNewVersionPermission"));
  const gate = await folderGate(db, tree, file.folderId);
  if (gate.gated) return render(lang, gate.message ?? GATE_MESSAGE);
  const standard = await standardForFolder(db, tree, file.folderId);
  if (standard) {
    const r = validateName(standard, file.name, lang);
    if (!r.ok) return render(lang, msg("files:errors.nameNotStandard", { errors: r.errors.join("; ") }));
  }
  const defs = await effectiveDefinitions(db, tree, file.folderId);
  const missing = validateAttributes(
    defs.filter((d) => d.required),
    file.attributes,
    { lang },
  );
  if (missing.length) return missing.map((e) => e.message).join(" ");
  return null;
}
