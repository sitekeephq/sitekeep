/**
 * The model list of Model Görüntüleyici's IFC tab (features/coordination/model-list.ts): search and filters in the
 * address, Turkish case folding, the discipline from the naming standard, tri-state folder selection, cleaning up
 * `?v=`, the panel's session memory; the Dokümanlar change channel and the way back to Dokümanlar.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NamingStandard } from "@sitekeep/shared";
import {
  NO_FILTERS,
  activeFilterCount,
  disciplineFields,
  disciplineOf,
  folderLeaf,
  groupByFolder,
  isInProgress,
  matchesModel,
  missingVersions,
  modelType,
  readModelFilters,
  readPanelMemory,
  readVersions,
  rememberPanel,
  selectionState,
  statusKey,
  toggleIds,
  writeModelFilters,
  writeVersions,
  viewpointGuids,
  viewpointPlan,
} from "../../src/features/coordination/model-list";
import { chooseMotor, ifcViewerPath } from "../../src/features/coordination/model-motor";
import { docsChangeOf, docsChannelName } from "../../src/shared/lib/docs-channel";
import { docsMenuPath } from "../../src/shared/lib/remember";

const q = (s: string) => new URLSearchParams(s);

function model(over: Partial<{ id: string; fileName: string; folderId: string; folderPath: string; derivativeStatus: "ready" | "failed" | "pending" | "processing" | "none"; uploadedAt: string }>) {
  return {
    id: "m1",
    fileName: "ZAVM-PAS-ZZ-01-M3-A-0001.ifc",
    folderId: "f1",
    folderPath: "WIP / Mimari",
    derivativeStatus: "ready" as const,
    uploadedAt: "2026-11-20T10:00:00.000Z",
    ...over,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("filters in the address", () => {
  it("reads and writes Turkish parameter names, dropping empty ones", () => {
    const f = readModelFilters(q("ara=kiriş&durum=hazir,hata,bogus&tur=IFC&klasor=a,b&tarih=2026-01-01..&disiplin=A,S"));
    expect(f).toEqual({ q: "kiriş", status: ["hazir", "hata"], types: ["ifc"], folders: ["a", "b"], from: "2026-01-01", to: null, disciplines: ["A", "S"] });
    expect(activeFilterCount(f)).toBe(5);
    const p = writeModelFilters(q("v=x&ara=old&durum=hata"), { ...NO_FILTERS, status: ["isleniyor"], to: "2026-02-01" });
    expect(p.toString()).toBe("v=x&durum=isleniyor&tarih=..2026-02-01");
    expect(readModelFilters(q("tarih=nonsense..2026-13"))).toMatchObject({ from: null, to: null });
    expect(writeModelFilters(q("ara=x"), { ...NO_FILTERS, q: "   " }).has("ara")).toBe(false);
  });

  it("are the IFC tab's parameters", () => {
    expect(chooseMotor(q("ara=kolon"), "autodesk", true)).toBe("ifc");
  });
});

describe("search and filters", () => {
  it("matches name and folder with Turkish case folding, every word", () => {
    const m = model({ fileName: "KİRİŞ-Planı.ifc", folderPath: "WIP / Taşıyıcı Sistem" });
    expect(matchesModel(m, { ...NO_FILTERS, q: "kiriş" })).toBe(true);
    expect(matchesModel(m, { ...NO_FILTERS, q: "KIRIŞ taşıyıcı" })).toBe(true);
    expect(matchesModel(m, { ...NO_FILTERS, q: "kiriş mekanik" })).toBe(false);
  });

  it("filters by status, type, folder, upload date and discipline", () => {
    const m = model({ derivativeStatus: "processing", fileName: "a.RVT", uploadedAt: "2026-03-05T23:00:00Z" });
    expect(statusKey("processing")).toBe("isleniyor");
    expect(statusKey("pending")).toBe("isleniyor");
    expect(isInProgress("pending")).toBe(true);
    expect(isInProgress("failed")).toBe(false);
    expect(modelType("a.RVT")).toBe("rvt");
    expect(matchesModel(m, { ...NO_FILTERS, status: ["isleniyor"] })).toBe(true);
    expect(matchesModel(m, { ...NO_FILTERS, status: ["hazir", "hata"] })).toBe(false);
    expect(matchesModel(m, { ...NO_FILTERS, types: ["ifc"] })).toBe(false);
    expect(matchesModel(m, { ...NO_FILTERS, folders: ["f2"] })).toBe(false);
    expect(matchesModel(m, { ...NO_FILTERS, from: "2026-03-05", to: "2026-03-05" })).toBe(true);
    expect(matchesModel(m, { ...NO_FILTERS, from: "2026-03-06" })).toBe(false);
    expect(matchesModel(m, { ...NO_FILTERS, disciplines: ["A"] }, () => "A")).toBe(true);
    expect(matchesModel(m, { ...NO_FILTERS, disciplines: ["A"] }, () => null)).toBe(false);
  });
});

describe("discipline from the naming standard", () => {
  const iso: NamingStandard = {
    name: "ISO 19650",
    delimiter: "-",
    fields: [
      { name: "Proje", type: "text" },
      { name: "Yaratıcı", type: "text" },
      { name: "Hacim", type: "text" },
      { name: "Konum", type: "text" },
      { name: "Tür", type: "list", values: [{ code: "M3" }, { code: "DR" }] },
      { name: "Rol", type: "list", values: [{ code: "A", description: "Mimari" }, { code: "S", description: "Statik" }] },
      { name: "Numara", type: "number", digits: 4 },
    ],
  };
  const plain: NamingStandard = { name: "Serbest", delimiter: "_", fields: [{ name: "Ad", type: "text" }] };

  it("finds the role / discipline field and reads it from file names", () => {
    const fields = disciplineFields([plain, iso]);
    expect(fields.map((f) => f.field)).toEqual(["Rol"]);
    expect(fields[0]!.labels).toEqual({ A: "Mimari", S: "Statik" });
    expect(disciplineOf("ZAVM-PAS-ZZ-01-M3-S-0001.ifc", fields)).toBe("S");
    expect(disciplineOf("serbest-isim.ifc", fields)).toBeNull();
  });

  it("is absent without a discipline field (the filter is hidden)", () => {
    expect(disciplineFields([plain])).toEqual([]);
    expect(disciplineOf("ZAVM-PAS-ZZ-01-M3-S-0001.ifc", [])).toBeNull();
  });
});

describe("selection", () => {
  it("tri-state of a folder's ready models", () => {
    expect(selectionState(["a", "b"], [])).toBe("none");
    expect(selectionState(["a", "b"], ["b", "x"])).toBe("some");
    expect(selectionState(["a", "b"], ["a", "b"])).toBe("all");
    expect(selectionState([], ["a"])).toBe("none");
  });

  it("adds in list order without duplicates and removes", () => {
    expect(toggleIds(["x", "a"], ["a", "b", "b", "c"], true)).toEqual(["x", "a", "b", "c"]);
    expect(toggleIds(["x", "a", "b"], ["a", "b"], false)).toEqual(["x"]);
  });

  it("reads and writes ?v=", () => {
    expect(readVersions(q("v=a,,b"))).toEqual(["a", "b"]);
    expect(writeVersions(q("v=a&ara=x"), []).toString()).toBe("ara=x");
    expect(writeVersions(q(""), ["a", "b"]).get("v")).toBe("a,b");
  });

  it("finds open ids that are gone once the list is loaded", () => {
    expect(missingVersions(["a", "b"], null)).toEqual([]);
    expect(missingVersions(["a", "b"], [{ id: "a" }])).toEqual(["b"]);
  });

  it("groups by folder in list order", () => {
    const g = groupByFolder([model({ id: "1", folderPath: "B" }), model({ id: "2", folderPath: "A", folderId: "fa" }), model({ id: "3", folderPath: "B" })]);
    expect(g.map((x) => [x.path, x.models.map((m) => m.id)])).toEqual([["B", ["1", "3"]], ["A", ["2"]]]);
    expect(folderLeaf("Proje / WIP / Mimari")).toBe("Mimari");
  });
});

describe("panel memory (sessionStorage)", () => {
  it("keeps scroll and closed folders per project", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    expect(readPanelMemory("p1")).toEqual({ scroll: 0, collapsed: [] });
    rememberPanel("p1", { scroll: 240, collapsed: ["WIP / Mimari"] });
    expect(readPanelMemory("p1")).toEqual({ scroll: 240, collapsed: ["WIP / Mimari"] });
    expect(readPanelMemory("p2")).toEqual({ scroll: 0, collapsed: [] });
  });

  it("works without storage", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("sessionStorage", { getItem: blocked, setItem: blocked });
    expect(() => rememberPanel("p1", { scroll: 1, collapsed: [] })).not.toThrow();
    expect(readPanelMemory("p1")).toEqual({ scroll: 0, collapsed: [] });
  });
});

describe("Dokümanlar changes and the way back", () => {
  it("announces writes under files, folders, versions and the trash only", () => {
    expect(docsChangeOf("POST", "/projects/p1/folders/f1/files")).toEqual({ projectId: "p1", kind: "folders" });
    expect(docsChangeOf("DELETE", "/projects/p1/files/x")).toEqual({ projectId: "p1", kind: "files" });
    expect(docsChangeOf("PATCH", "/projects/p1/files/x")).toEqual({ projectId: "p1", kind: "files" });
    expect(docsChangeOf("POST", "/projects/p1/versions/v/convert-again")).toEqual({ projectId: "p1", kind: "versions" });
    expect(docsChangeOf("POST", "/projects/p1/trash/files/x/restore")).toEqual({ projectId: "p1", kind: "trash" });
    expect(docsChangeOf("GET", "/projects/p1/files/x")).toBeNull();
    expect(docsChangeOf("POST", "/projects/p1/issues")).toBeNull();
    expect(docsChannelName("p1")).toBe("sitekeep.docs.p1");
  });

  it("opens the viewer from Dokümanlar with the folder, and the menu goes to the last folder", () => {
    expect(ifcViewerPath("p1", "v1", "f9")).toBe("/projects/p1/viewer?v=v1&from=f9");
    expect(ifcViewerPath("p1", "v1", null, { cmp: "v0,v1" })).toBe("/projects/p1/viewer?v=v1&cmp=v0,v1");
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    expect(docsMenuPath("p1")).toBe("files");
    store.set("cde.docs.lastFolder.p1", "0f8c6d8e-1111-4222-8333-444455556666");
    expect(docsMenuPath("p1")).toBe("files/0f8c6d8e-1111-4222-8333-444455556666");
    store.set("cde.docs.lastFolder.p1", "../evil");
    expect(docsMenuPath("p1")).toBe("files");
  });
});

// Demo QA: an issue whose viewpoint refers to a model that is not loaded hid the open model.
describe("issue viewpoint plan", () => {
  const known = [{ id: "a" }, { id: "b" }];
  const none = new Set<string>();
  it("loads the viewpoint's models that are not open, waits for them, then applies", () => {
    expect(viewpointPlan(["b"], { requested: ["a"], loaded: ["a"], known, failed: none })).toEqual({ kind: "load", add: ["b"] });
    expect(viewpointPlan(["b"], { requested: ["a", "b"], loaded: ["a"], known, failed: none })).toEqual({ kind: "wait" });
    expect(viewpointPlan(["b"], { requested: ["a", "b"], loaded: ["a", "b"], known, failed: none })).toEqual({ kind: "apply" });
    expect(viewpointPlan([], { requested: ["a"], loaded: ["a"], known, failed: none })).toEqual({ kind: "apply" });
  });
  it("keeps the view when a model of the viewpoint is gone or failed, and waits for the model list", () => {
    expect(viewpointPlan(["x"], { requested: ["a"], loaded: ["a"], known, failed: none })).toEqual({ kind: "unavailable", missing: ["x"] });
    expect(viewpointPlan(["b"], { requested: ["a", "b"], loaded: ["a"], known, failed: new Set(["b"]) })).toEqual({ kind: "unavailable", missing: ["b"] });
    expect(viewpointPlan(["b"], { requested: ["a"], loaded: ["a"], known: null, failed: none })).toEqual({ kind: "wait" });
  });
  it("collects the elements a viewpoint points at", () => {
    expect(viewpointGuids({ selection: ["g1"], visibility: { exceptions: ["g2", "g1"] }, coloring: [{ guids: ["g3"] }] })).toEqual(["g1", "g2", "g3"]);
  });
});
