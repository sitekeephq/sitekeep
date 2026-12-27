/**
 * Headless upload (SiteKeep extension of OpenCDE Documents 1.0, docs/features/OPENCDE.md §3b):
 * `upload-documents` with `sitekeep:target` skips the browser page. The same checks the upload page
 * makes (pages.ts "Gönder") run here for each file with its own `sitekeep:metadata`: upload right and
 * review gate of the target folder, file name and naming standard, CDE guards, ISO 19650 codes against
 * the folder's state, typed and required attributes; a new version (document_id) follows the rules of
 * "Yeni Versiyon". The result is either the values to store per file or the problems per file.
 */
import { and, eq, isNull } from "drizzle-orm";
import {
  codeProfile,
  OPENCDE_REVISION_KEY,
  OPENCDE_SUITABILITY_KEY,
  splitExtension,
  validateAttributes,
  validateCodes,
  validateName,
  type CdeCodeWarningDto,
  type OpenCdeHeadlessProblem,
  type OpenCdeUploadMetadata,
} from "@sitekeep/shared";
import { FolderTree, projectAccess, requireAction, type AuthUser } from "../core/security/access.js";
import type { Db } from "../db/index.js";
import { files } from "../db/schema.js";
import { HttpError, forbidden, notFound } from "../core/platform/http.js";
import { cleanFileName } from "../modules/documents/files.js";
import { newVersionBlocker } from "../files/new-version.js";
import { effectiveDefinitions, freeAttributeErrors } from "../modules/documents/attributes.js";
import { standardForFolder } from "../modules/documents/naming-routes.js";
import { GATE_MESSAGE, folderGate } from "../workflow/service.js";
import { checkUpload } from "../cde/guards.js";
import { codeErrorMsg, loadCodeSettings } from "../cde/codes.js";
import { cdeStateOf } from "../cde/state.js";
import { msg, render, tFor } from "../i18n/index.js";

export interface HeadlessFileInput {
  session_file_id: string;
  file_name: string;
  document_id?: string | null;
  metadata?: OpenCdeUploadMetadata | null;
}

export interface HeadlessFilePlan {
  sessionFileId: string;
  /** Name in the CDE: the file name (new document) or the existing document's name (new version). */
  targetName: string;
  folderId: string;
  attributes: Record<string, string>;
  comment: string | null;
}

export type HeadlessCheck =
  | { ok: true; projectId: string; folderId: string; files: HeadlessFilePlan[]; warnings: (CdeCodeWarningDto & { session_file_id: string })[] }
  | { ok: false; files: { session_file_id: string; problems: OpenCdeHeadlessProblem[] }[] };

const clean = (v: string | null | undefined) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * Checks a headless upload for `user` (a token's user) into `target`. Folder-level refusals (no access to the
 * project or folder, no upload right, a gated folder) throw 404 / 403 like the page; everything per file is
 * returned as problems (the route answers 422 `validation_failed`).
 */
export async function checkHeadlessUpload(
  db: Db,
  user: AuthUser,
  target: { project_id: string; folder_id: string },
  input: HeadlessFileInput[],
  lang: string,
): Promise<HeadlessCheck> {
  const tl = tFor(lang);
  const a = await projectAccess(db, target.project_id, user);
  const tree = await FolderTree.load(db, a.project.id);
  if (!tree.byId.has(target.folder_id) || !tree.visible(a.principal, target.folder_id)) throw notFound(msg("opencde:entities.folder"));

  const problems = new Map<string, OpenCdeHeadlessProblem[]>();
  const push = (id: string, code: string, message: string) => {
    const list = problems.get(id) ?? [];
    if (!list.some((p) => p.code === code && p.message === message)) list.push({ code, message });
    problems.set(id, list);
  };
  const newFiles = input.filter((f) => !f.document_id);
  if (newFiles.length) {
    requireAction(tree, a, target.folder_id, "upload");
    const gate = await folderGate(db, tree, target.folder_id);
    if (gate.gated) throw forbidden(gate.message ?? GATE_MESSAGE);
  }
  const standard = newFiles.length ? await standardForFolder(db, tree, target.folder_id) : null;
  const folderDefs = newFiles.length ? await effectiveDefinitions(db, tree, target.folder_id) : [];
  const codeSettings = input.some((f) => clean(f.metadata?.revision) || clean(f.metadata?.suitability)) ? await loadCodeSettings(db, a.project.id) : null;
  const profile = codeSettings ? codeProfile(codeSettings) : null;
  const warnings: (CdeCodeWarningDto & { session_file_id: string })[] = [];
  const plans: HeadlessFilePlan[] = [];
  const seen = new Set<string>();

  for (const f of input) {
    const id = f.session_file_id;
    const meta = f.metadata ?? {};
    const attributes: Record<string, string> = {};
    for (const [k, v] of Object.entries(meta.attributes ?? {})) if (k.trim() && typeof v === "string" && v.trim()) attributes[k.trim()] = v.trim();

    // Where the file goes and under which name.
    let folderId = target.folder_id;
    let name: string | null = null;
    let existingAttributes: Record<string, string> | null = null;
    if (f.document_id) {
      const [doc] = await db
        .select()
        .from(files)
        .where(and(eq(files.id, f.document_id), isNull(files.deletedAt)));
      if (!doc || doc.projectId !== a.project.id || !tree.byId.has(doc.folderId)) {
        push(id, "document", tl("opencde:errors.documentNotInProject"));
        continue;
      }
      const blocker = await newVersionBlocker(db, tree, a, doc, lang);
      if (blocker) push(id, "document", blocker);
      folderId = doc.folderId;
      name = doc.name;
      existingAttributes = doc.attributes;
    } else {
      name = cleanFileName(f.file_name);
      if (!name) {
        push(id, "invalid_name", tl("opencde:errors.invalidFileName"));
        continue;
      }
      if (seen.has(name.toLocaleLowerCase("tr"))) push(id, "duplicate_name", tl("opencde:errors.duplicateName"));
      seen.add(name.toLocaleLowerCase("tr"));
      if (splitExtension(name).extension.toLowerCase() !== splitExtension(f.file_name).extension.toLowerCase())
        push(id, "extension", tl("opencde:errors.extensionChanged", { ext: splitExtension(f.file_name).extension.toLowerCase() }));
      if (standard) {
        const v = validateName(standard, name, lang);
        if (!v.ok) push(id, "naming", tl("opencde:errors.namingStandardShort", { errors: v.errors.join("; ") }));
      }
      try {
        await checkUpload(db, { projectId: a.project.id, access: a, tree, source: "opencde", lang, folderId, name, existingFileId: null });
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        push(id, "guard", err.msg ? render(lang, err.msg) : err.message);
      }
    }

    // ISO 19650 codes: normalised, checked against the state of the folder the version goes to.
    const codeInput = { suitabilityCode: clean(meta.suitability), revisionCode: clean(meta.revision) };
    if (profile && (codeInput.suitabilityCode || codeInput.revisionCode)) {
      const state = cdeStateOf(tree, folderId);
      const r = validateCodes(profile, state, codeInput);
      for (const e of r.errors) {
        const text = render(lang, codeErrorMsg(profile, state, e));
        if (codeSettings!.enforceTransitions) push(id, "codes", text);
        else warnings.push({ ...e, state, message: text, session_file_id: id });
      }
      const normalised = validateCodes(profile, null, codeInput).codes;
      if (normalised.revisionCode) attributes[OPENCDE_REVISION_KEY] = normalised.revisionCode;
      if (normalised.suitabilityCode) attributes[OPENCDE_SUITABILITY_KEY] = normalised.suitabilityCode;
    }

    // Typed attributes of the folder; the required ones for a new document.
    const defs = f.document_id ? await effectiveDefinitions(db, tree, folderId) : folderDefs;
    for (const e of [
      ...validateAttributes(defs, attributes, { partial: true, lang }),
      ...(f.document_id ? [] : validateAttributes(defs.filter((d) => d.required), attributes, { lang })),
      ...freeAttributeErrors(a.project, defs, attributes, existingAttributes, lang),
    ])
      push(id, "attribute", e.message);

    plans.push({ sessionFileId: id, targetName: name, folderId, attributes, comment: clean(meta.description) });
  }

  if (problems.size)
    return {
      ok: false,
      files: input.filter((f) => problems.has(f.session_file_id)).map((f) => ({ session_file_id: f.session_file_id, problems: problems.get(f.session_file_id)! })),
    };
  return { ok: true, projectId: a.project.id, folderId: target.folder_id, files: plans, warnings };
}
