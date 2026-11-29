import { afterEach, describe, expect, it } from "vitest";
import {
  buildTourSteps,
  dropTourStep,
  isTourDone,
  markTourClosed,
  markTourDone,
  MODEL_TOUR_GROUP,
  pickTourModel,
  shouldAutoStartTour,
  TOUR_MAX_CLOSES,
  TOUR_MODULE_PAGES,
  TOUR_STORAGE_KEY,
  type TourStep,
} from "../../src/features/onboarding/tour";
import en from "../../src/i18n/locales/en/onboarding.json";
import tr from "../../src/i18n/locales/tr/onboarding.json";

function makeStorage(mem: Map<string, string>) {
  return {
  getItem(key: string) {
    return mem.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    mem.set(key, value);
  },
  removeItem(key: string) {
    mem.delete(key);
  },
  clear() {
    mem.clear();
  },
  get length() {
    return mem.size;
  },
  key() {
    return null;
  },
  };
}
const mem = new Map<string, string>();
const session = new Map<string, string>();
const memoryStorage = makeStorage(mem);

describe("product tour", () => {
  afterEach(() => {
    mem.clear();
    session.clear();
  });

  const DEMOTR = ["01-TASARIM ÇALIŞMALARI", "02-Onaya Sunulan (Shared for Approval)", "002-İstasyonlar", "S16", "01-Mimari"].map((name, i) => ({ id: `f${i}`, name }));
  const allMenu = new Set(["today", "files", "viewer", ...TOUR_MODULE_PAGES]);
  const get = (o: unknown, key: string) => key.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown> | undefined)?.[k], o);

  it("walks Bugün, Dokümanlar down to the model, the viewer, the modules and page tours (#289 T1, T3)", () => {
    const steps = buildTourSteps({ model: { versionId: "v1", folders: DEMOTR }, menu: allMenu });
    const ids = steps.map((s) => s.id);
    expect(ids.slice(0, 5)).toEqual(["nav-today", "today-grid", "nav-files", "files-tree", "files-upload"]);
    expect(ids.slice(5, 10)).toEqual(["folder-0", "folder-1", "folder-2", "folder-3", "folder-4"]);
    expect(ids.slice(10)).toEqual(["docs-meta", "open-model", "nav-viewer", "viewer-models", "viewer-hud", ...TOUR_MODULE_PAGES.map((p) => `nav-${p}`), "page-tours"]);
    // Each folder step is reached from its parent; folder names are data, not texts.
    expect(steps[5]).toMatchObject({ href: "files", target: "folder-id:f0", values: { name: "01-TASARIM ÇALIŞMALARI" } });
    expect(steps[9]).toMatchObject({ href: "files/f3", target: "folder-id:f4" });
    expect(steps[11]).toMatchObject({ href: "files/f4", target: "version:v1" });
    // T5: the viewer opens with the model and the last viewer step waits for it.
    const hud = steps.find((s) => s.id === "viewer-hud")!;
    expect(hud.href).toBe("viewer?v=v1");
    expect(hud.ready).toContain("data-loaded");
    // The tour ends on the page tour button, not on the viewer.
    expect(steps.at(-1)!.id).toBe("page-tours");
  });

  it("without a ready model: no folder steps, an empty-viewer text, no waiting", () => {
    const steps = buildTourSteps({ model: null, menu: new Set(["works", "issues"]) });
    expect(steps.some((s) => s.group === MODEL_TOUR_GROUP)).toBe(false);
    expect(steps.find((s) => s.id === "files-tree")!.bodyKey).toBe("tour.steps.filesTree.body");
    const hud = steps.find((s) => s.id === "viewer-hud")!;
    expect(hud.ready).toBeUndefined();
    expect(hud.bodyKey).toBe("tour.steps.viewerHud.bodyEmpty");
    // Modules that are off (or hidden from the menu) are not in the tour, so the counter is right.
    expect(steps.filter((s) => s.id.startsWith("nav-") && !["nav-today", "nav-files", "nav-viewer"].includes(s.id)).map((s) => s.id)).toEqual(["nav-works", "nav-issues"]);
  });

  it("a model whose folders cannot be walked still opens in the viewer", () => {
    const steps = buildTourSteps({ model: { versionId: "v9", folders: null }, menu: allMenu });
    expect(steps.some((s) => s.group === MODEL_TOUR_GROUP)).toBe(false);
    expect(steps.find((s) => s.id === "nav-viewer")!.href).toBe("viewer?v=v9");
    // A model in the root folder: no folder steps, but the file list and Modeli Aç.
    const root = buildTourSteps({ model: { versionId: "v2", folders: [] }, menu: allMenu });
    expect(root.filter((s) => s.group === MODEL_TOUR_GROUP).map((s) => s.id)).toEqual(["docs-meta", "open-model"]);
  });

  it("every step text exists in Turkish and English", () => {
    const all: TourStep[] = [
      ...buildTourSteps({ model: { versionId: "v1", folders: DEMOTR }, menu: allMenu }),
      ...buildTourSteps({ model: null, menu: allMenu }),
    ];
    for (const s of all)
      for (const key of [s.titleKey, s.bodyKey]) {
        expect(typeof get(tr, key), `tr ${key}`).toBe("string");
        expect(typeof get(en, key), `en ${key}`).toBe("string");
      }
    // No Turkish folder names in the English texts (#289 T8).
    expect(JSON.stringify(en.tour)).not.toMatch(/TASARIM|İstasyon|Mimari|Onaya/);
  });

  it("a missing step is left out with its group; the counter follows", () => {
    const steps = buildTourSteps({ model: { versionId: "v1", folders: DEMOTR }, menu: allMenu });
    const at = steps.findIndex((s) => s.id === "folder-2");
    const next = dropTourStep(steps, at);
    expect(next.steps.some((s) => s.group === MODEL_TOUR_GROUP)).toBe(false);
    expect(next.steps.length).toBe(steps.length - 7);
    expect(next.steps[next.index]!.id).toBe("nav-viewer");
    const plain = dropTourStep(steps, steps.findIndex((s) => s.id === "nav-forms"));
    expect(plain.steps.length).toBe(steps.length - 1);
    expect(plain.steps[plain.index]!.id).toBe("nav-coordination");
  });

  it("picks a ready model, preferring the folder structure up to five levels deep", () => {
    const m = (id: string, folderPath: string, derivativeStatus = "ready") => ({ id, folderPath, derivativeStatus, noPreview: null, isLatest: true });
    expect(pickTourModel([m("a", "Proje Dosyaları / 00-Genel", "pending")])).toBeNull();
    expect(pickTourModel([m("a", "A / B"), m("b", "A / B / C / D / E"), m("c", "A / B / C")])!.id).toBe("b");
    expect(pickTourModel([m("a", "A / B / C / D / E / F / G"), m("b", "A / B")])!.id).toBe("b");
    expect(pickTourModel([m("a", "A / B / C / D / E / F / G"), m("b", "A / B / C / D / E / F")])!.id).toBe("b");
    expect(pickTourModel([{ ...m("a", "A / B / C"), noPreview: "too_large" }, m("b", "A")])!.id).toBe("b");
  });

  it("persists completion", () => {
    Object.defineProperty(globalThis, "localStorage", { value: memoryStorage, configurable: true });
    expect(isTourDone()).toBe(false);
    markTourDone();
    expect(isTourDone()).toBe(true);
    expect(mem.get(TOUR_STORAGE_KEY)).toBe("done");
    expect(shouldAutoStartTour()).toBe(false);
  });

  it("Esc / Atla is not completion: the tour comes back in a later session, until closed twice (#289 T9)", () => {
    Object.defineProperty(globalThis, "localStorage", { value: memoryStorage, configurable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: makeStorage(session), configurable: true });
    expect(shouldAutoStartTour()).toBe(true);
    markTourClosed();
    expect(isTourDone()).toBe(false);
    // Not again in the same session…
    expect(shouldAutoStartTour()).toBe(false);
    // …but in the next one.
    session.clear();
    expect(shouldAutoStartTour()).toBe(true);
    for (let i = 1; i < TOUR_MAX_CLOSES; i++) markTourClosed();
    session.clear();
    expect(shouldAutoStartTour()).toBe(false);
    // Finishing later still counts as done.
    markTourDone();
    markTourClosed();
    expect(mem.get(TOUR_STORAGE_KEY)).toBe("done");
  });
});
