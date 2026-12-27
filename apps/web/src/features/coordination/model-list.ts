/**
 * The model list of Model Görüntüleyici's IFC (OpenBIM) tab (docs/features/VIEWERS.md#model-list): search, filters,
 * folder groups, "Tümü / Hiçbiri" and the open models in `?v=`. Pure helpers, kept apart from the page so they can be
 * tested without a viewer.
 *
 * The filters live in the address with Turkish names like the rest of the app:
 * `ara` (name or folder), `durum` (hazir,isleniyor,hata), `tur` (ifc,rvt), `klasor` (folder ids),
 * `tarih` (upload date range "2026-01-01..2026-02-01", either side may be empty) and `disiplin` (codes of the
 * naming standard's discipline / role field, only when the project names its files that way).
 */
import { disciplineFrom, foldTr, nameFields, parseName, splitExtension, type NamingStandard } from "@sitekeep/shared";
import type { ModelVersion } from "../../shared/api/api";

export const MODEL_STATUSES = ["hazir", "isleniyor", "hata"] as const;
export type ModelStatusKey = (typeof MODEL_STATUSES)[number];

/** Address parameters of the list (the IFC tab owns them, model-motor.ts). */
export const MODEL_LIST_PARAMS = ["ara", "durum", "tur", "klasor", "tarih", "disiplin"] as const;

/** More models than this at once asks first (they are downloaded and drawn together). */
export const BULK_CONFIRM_ABOVE = 10;

export interface ModelFilters {
  q: string;
  status: ModelStatusKey[];
  types: string[];
  folders: string[];
  /** Upload date, inclusive, "YYYY-MM-DD"; null = open. */
  from: string | null;
  to: string | null;
  disciplines: string[];
}

export const NO_FILTERS: ModelFilters = { q: "", status: [], types: [], folders: [], from: null, to: null, disciplines: [] };

const list = (v: string | null) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function readModelFilters(params: URLSearchParams): ModelFilters {
  const [from = "", to = ""] = (params.get("tarih") ?? "").split("..");
  return {
    q: params.get("ara") ?? "",
    status: list(params.get("durum")).filter((s): s is ModelStatusKey => (MODEL_STATUSES as readonly string[]).includes(s)),
    types: list(params.get("tur")).map((x) => x.toLowerCase()),
    folders: list(params.get("klasor")),
    from: DAY.test(from) ? from : null,
    to: DAY.test(to) ? to : null,
    disciplines: list(params.get("disiplin")),
  };
}

/** Writes the filters into `p` (empty ones are removed) and returns it, for a functional `setParams`. */
export function writeModelFilters(p: URLSearchParams, f: ModelFilters): URLSearchParams {
  const put = (k: string, v: string) => (v ? p.set(k, v) : p.delete(k));
  put("ara", f.q.trim() ? f.q : "");
  put("durum", f.status.join(","));
  put("tur", f.types.join(","));
  put("klasor", f.folders.join(","));
  put("tarih", f.from || f.to ? `${f.from ?? ""}..${f.to ?? ""}` : "");
  put("disiplin", f.disciplines.join(","));
  return p;
}

export function activeFilterCount(f: ModelFilters): number {
  return [f.status.length, f.types.length, f.folders.length, f.from || f.to ? 1 : 0, f.disciplines.length].filter(Boolean).length;
}

export function statusKey(status: ModelVersion["derivativeStatus"]): ModelStatusKey {
  if (status === "ready") return "hazir";
  if (status === "failed") return "hata";
  return "isleniyor";
}

/** Waiting for or in conversion: the list is polled while one is shown. */
export function isInProgress(status: ModelVersion["derivativeStatus"]): boolean {
  return status === "pending" || status === "processing";
}

/** File type of a model ("ifc", "rvt"): its extension in lower case. */
export function modelType(fileName: string): string {
  return splitExtension(fileName).extension.toLowerCase() || "?";
}

/** Name of a folder path's last part ("Proje / WIP / Mimari" → "Mimari"). */
export function folderLeaf(path: string): string {
  const parts = path.split("/").map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

type Listed = Pick<ModelVersion, "id" | "fileName" | "folderId" | "folderPath" | "derivativeStatus" | "uploadedAt">;

/**
 * Whether a model passes the search and filters. The search matches the file name or its folder path, Turkish case
 * folded ("KİRİŞ" finds "kiriş"); every word must match.
 */
export function matchesModel(m: Listed, f: ModelFilters, discipline: (m: Listed) => string | null = () => null): boolean {
  const words = foldTr(f.q).split(/\s+/).filter(Boolean);
  if (words.length) {
    const hay = foldTr(`${m.fileName} ${m.folderPath}`);
    if (!words.every((w) => hay.includes(w))) return false;
  }
  if (f.status.length && !f.status.includes(statusKey(m.derivativeStatus))) return false;
  if (f.types.length && !f.types.includes(modelType(m.fileName))) return false;
  if (f.folders.length && !f.folders.includes(m.folderId)) return false;
  const day = m.uploadedAt.slice(0, 10);
  if (f.from && day < f.from) return false;
  if (f.to && day > f.to) return false;
  if (f.disciplines.length) {
    const d = discipline(m);
    if (!d || !f.disciplines.includes(d)) return false;
  }
  return true;
}

/** How many of `ids` are in `selected`: a folder header's tri-state checkbox. */
export function selectionState(ids: readonly string[], selected: readonly string[]): "all" | "some" | "none" {
  if (!ids.length) return "none";
  const n = ids.filter((id) => selected.includes(id)).length;
  return n === 0 ? "none" : n === ids.length ? "all" : "some";
}

/** `current` with `ids` added (in list order, no duplicates) or removed. */
export function toggleIds(current: readonly string[], ids: readonly string[], on: boolean): string[] {
  if (on) return [...current, ...ids.filter((id, i) => !current.includes(id) && ids.indexOf(id) === i)];
  return current.filter((id) => !ids.includes(id));
}

/** The `v` address list (comma separated ids). */
export function readVersions(p: URLSearchParams): string[] {
  return list(p.get("v"));
}

/** Sets or removes `v` in `p` and returns it. */
export function writeVersions(p: URLSearchParams, ids: readonly string[]): URLSearchParams {
  if (ids.length) p.set("v", ids.join(","));
  else p.delete("v");
  return p;
}

/**
 * Ids of `v` that no longer exist: not among the project's model versions (any version, `?all=1`), e.g. a file
 * deleted or moved where this person cannot see it. Empty until the list is loaded.
 */
export function missingVersions(requested: readonly string[], known: readonly { id: string }[] | null): string[] {
  if (!known) return [];
  const ids = new Set(known.map((k) => k.id));
  return requested.filter((id) => !ids.has(id));
}

/** Groups models by folder path, in the list's order. */
export function groupByFolder<T extends Listed>(models: readonly T[]): { path: string; folderId: string; models: T[] }[] {
  const out = new Map<string, { path: string; folderId: string; models: T[] }>();
  for (const m of models) {
    const g = out.get(m.folderPath) ?? { path: m.folderPath, folderId: m.folderId, models: [] };
    g.models.push(m);
    out.set(m.folderPath, g);
  }
  return [...out.values()];
}

/** The naming standard field that holds the discipline or role (ISO 19650 "Role"), with its codes' descriptions. */
export interface DisciplineField {
  standard: NamingStandard;
  field: string;
  labels: Record<string, string>;
}

/** Discipline / role fields of the project's naming standards; empty when none has one (the filter is hidden then). */
export function disciplineFields(standards: readonly NamingStandard[]): DisciplineField[] {
  const out: DisciplineField[] = [];
  for (const standard of standards) {
    for (const f of nameFields(standard)) {
      if (!disciplineFrom({ [f.name]: "x" })) continue;
      const values = f.type === "list" ? f.values : f.type === "text" ? (f.suggestions ?? []) : [];
      out.push({ standard, field: f.name, labels: Object.fromEntries(values.filter((v) => v.description).map((v) => [v.code, v.description!])) });
      break;
    }
  }
  return out;
}

/** The discipline code of a file name under the first standard it follows; null when it follows none. */
export function disciplineOf(fileName: string, fields: readonly DisciplineField[]): string | null {
  for (const d of fields) {
    const values = parseName(d.standard, fileName);
    const code = values?.[d.field]?.trim();
    if (code) return code;
  }
  return null;
}

/** Per-project session memory of the panel: scroll position and closed folder groups (storage may be blocked). */
export interface ModelPanelMemory {
  scroll: number;
  collapsed: string[];
}

const PANEL_KEY = (pid: string) => `sitekeep.viewer.modelPanel.${pid}`;

export function readPanelMemory(pid: string): ModelPanelMemory {
  try {
    const raw = sessionStorage.getItem(PANEL_KEY(pid));
    const parsed = raw ? (JSON.parse(raw) as Partial<ModelPanelMemory>) : null;
    return {
      scroll: typeof parsed?.scroll === "number" && parsed.scroll > 0 ? parsed.scroll : 0,
      collapsed: Array.isArray(parsed?.collapsed) ? parsed.collapsed.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return { scroll: 0, collapsed: [] };
  }
}

export function rememberPanel(pid: string, memory: ModelPanelMemory): void {
  try {
    sessionStorage.setItem(PANEL_KEY(pid), JSON.stringify(memory));
  } catch {
    // Storage blocked: the panel opens at the top with every folder open.
  }
}

/**
 * What opening an issue's viewpoint needs, given the models open now (demo QA: an issue whose viewpoint
 * refers to a model that is not loaded hid the open model). `load`: add these versions to the address;
 * `wait`: they are loading; `apply`: every model of the viewpoint is loaded (or it names none);
 * `unavailable`: a model of the viewpoint cannot be opened (gone, no access, failed): keep the view.
 */
export type ViewpointPlan = { kind: "load"; add: string[] } | { kind: "wait" } | { kind: "apply" } | { kind: "unavailable"; missing: string[] };

export function viewpointPlan(
  versions: readonly string[],
  o: { requested: readonly string[]; loaded: readonly string[]; known: readonly { id: string }[] | null; failed: ReadonlySet<string> },
): ViewpointPlan {
  const known = o.known ? new Set(o.known.map((k) => k.id)) : null;
  const missing = versions.filter((v) => (known && !known.has(v)) || o.failed.has(v));
  if (missing.length) return { kind: "unavailable", missing };
  if (!known && versions.some((v) => !o.requested.includes(v))) return { kind: "wait" };
  const add = versions.filter((v) => !o.requested.includes(v));
  if (add.length) return { kind: "load", add };
  return versions.every((v) => o.loaded.includes(v)) ? { kind: "apply" } : { kind: "wait" };
}

/** The element GlobalIds a viewpoint points at (selection, visibility exceptions, colours). */
export function viewpointGuids(vp: { selection?: string[]; visibility?: { exceptions?: string[] }; coloring?: { guids: string[] }[] }): string[] {
  return [...new Set([...(vp.selection ?? []), ...(vp.visibility?.exceptions ?? []), ...(vp.coloring ?? []).flatMap((c) => c.guids)])];
}
