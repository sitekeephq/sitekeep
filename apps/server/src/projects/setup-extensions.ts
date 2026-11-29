/**
 * Set-up wizard steps of the modules (SDK 0.23.0, docs/features/PROJECT_SETUP_WIZARD.md → Module steps).
 * A module that is on may add a step (`ServerModule.projectSetup`); the web step's value travels in the
 * request's `extensions[id]`. The dry run asks the module's `check`; creating the project calls `apply`
 * after the project and its template parts exist, each reported on its own. A value for a step whose
 * module is not on is reported as skipped, never an error, so a Community server ignores it.
 */
import { setupFolderStates, type ExpandedFolder } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import type { AuthUser } from "../core/security/access.js";
import type { Db } from "../db/index.js";
import { tFor } from "../i18n/index.js";
import type { ProjectSetupContext, ProjectSetupExtension, ProjectSetupOutcome } from "../sdk/module.js";

/** Report row of one module step after create (`extensions` of the create answer). */
export interface SetupExtensionReport extends ProjectSetupOutcome {
  id: string;
  /** The module that applied it; null when no module that is on has the step. */
  module: string | null;
}

/** Tests only: steps registered without a module package. */
const testExtensions: { module: string; ext: ProjectSetupExtension }[] = [];

export function registerSetupExtensionForTests(module: string, ext: ProjectSetupExtension): () => void {
  const entry = { module, ext };
  testExtensions.push(entry);
  return () => {
    const i = testExtensions.indexOf(entry);
    if (i >= 0) testExtensions.splice(i, 1);
  };
}

/** The modules that are on, set by app/modules.ts (no import of it here: the SDK binding would cycle). */
let source: () => { id: string; projectSetup?: ProjectSetupExtension[] }[] = () => [];

export function setSetupExtensionSource(fn: typeof source): void {
  source = fn;
}

/** The steps of the modules that are on, by id. */
export function setupExtensions(): Map<string, { module: string; ext: ProjectSetupExtension }> {
  const out = new Map<string, { module: string; ext: ProjectSetupExtension }>();
  for (const m of source()) for (const ext of m.projectSetup ?? []) out.set(ext.id, { module: m.id, ext });
  for (const entry of testExtensions) out.set(entry.ext.id, entry);
  return out;
}

/** The template's real (not on-demand) folders by path with their own or inherited ISO 19650 state, and ids after create. */
export function setupFolderList(list: readonly ExpandedFolder[], ids?: Map<string, string>): ProjectSetupContext["folders"] {
  return setupFolderStates(list).map((f) => ({ ...f, id: ids?.get(f.path) ?? null }));
}

interface Common {
  db: Db;
  user: AuthUser;
  lang: string;
  language: string;
  folders: ProjectSetupContext["folders"];
  values: Record<string, unknown> | undefined;
}

/** The dry run of the module steps: their errors block creating, their warnings are shown. */
export async function checkSetupExtensions(c: Common): Promise<{ errors: string[]; warnings: string[] }> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const available = setupExtensions();
  const t = tFor(c.lang);
  for (const [id, value] of Object.entries(c.values ?? {})) {
    const entry = available.get(id);
    if (!entry) {
      warnings.push(t("templates:setup.extensionUnavailable", { id }));
      continue;
    }
    if (!entry.ext.check) continue;
    try {
      const r = await entry.ext.check({ db: c.db, user: c.user, value, lang: c.lang, language: c.language, folders: c.folders });
      errors.push(...r.errors);
      warnings.push(...r.warnings);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  return { errors, warnings };
}

/** After create: each module step applied on its own; a failure is reported and never undoes the project. */
export async function applySetupExtensions(
  c: Common & { deps: ResolvedDeps | null; projectId: string; projectCode: string },
): Promise<SetupExtensionReport[]> {
  const out: SetupExtensionReport[] = [];
  const available = setupExtensions();
  const t = tFor(c.lang);
  for (const [id, value] of Object.entries(c.values ?? {})) {
    const entry = available.get(id);
    if (!entry) {
      out.push({ id, module: null, status: "skipped", notes: [t("templates:setup.extensionUnavailable", { id })] });
      continue;
    }
    if (!c.deps) {
      out.push({ id, module: entry.module, status: "skipped", notes: [] });
      continue;
    }
    try {
      const r = await entry.ext.apply({
        db: c.db,
        deps: c.deps,
        user: c.user,
        value,
        lang: c.lang,
        language: c.language,
        folders: c.folders,
        projectId: c.projectId,
        projectCode: c.projectCode,
      });
      out.push({ id, module: entry.module, status: r.status, ...(r.notes?.length ? { notes: r.notes } : {}) });
    } catch (e) {
      out.push({ id, module: entry.module, status: "failed", notes: [e instanceof Error ? e.message : String(e)] });
    }
  }
  return out;
}
