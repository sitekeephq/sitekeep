/**
 * The product tour ("Ürün Turu"): Bugün → Dokümanlar (down the folders to a model) → Model Görüntüleyici →
 * the other modules in the menu → page tours. The steps are built when the tour starts (#289 T1): the folder
 * steps follow the path to the first ready model of the project, not fixed folder names, and modules that
 * are off are left out, so the counter shows the steps that will really be shown.
 */
import type { ParseKeys } from "i18next";

/** Key of the "onboarding" namespace; translated when the step is shown. */
export type OnboardingKey = ParseKeys<"onboarding">;

export const TOUR_STORAGE_KEY = "cde.productTour.v1";
export const TOUR_QUERY = "tur";
export const TOUR_MENU_EVENT = "cde:tour-menu";
export const TOUR_START_EVENT = "cde:start-tour";
/** Targets: a `data-tour` value, or one of these prefixes. */
export const FOLDER_TARGET = "folder-id:";
export const VERSION_TARGET = "version:";
export const CSS_TARGET = "css:";
/** The steps from Dokümanlar down to the model: one missing (a folder not visible), the rest go too. */
export const MODEL_TOUR_GROUP = "model";

export function startProductTour() {
  window.dispatchEvent(new Event(TOUR_START_EVENT));
}

export type TourRoute = "today" | "files" | "viewer";

export type TourStep = {
  id: string;
  /** The page the step is on; none: wherever the person is (a menu entry, the page tour button). */
  route?: TourRoute;
  /** The exact address under /projects/:pid/ (a folder, the viewer with the model) when the page is not enough. */
  href?: string;
  /** `data-tour` value, or `folder-id:<id>`, `version:<id>`, `css:<selector>`. */
  target: string;
  /** Used when `target` is missing (e.g. no upload permission). */
  fallback?: string;
  titleKey: OnboardingKey;
  bodyKey: OnboardingKey;
  /** Interpolation values of the title and body (a folder name). */
  values?: Record<string, string>;
  /** Keep the phone project menu open so a sidenav target is visible. */
  openNav?: boolean;
  /** A click on the highlighted control also moves on. */
  click?: boolean;
  /** Scroll the docs grid so date/approval columns are in view. */
  scroll?: "end";
  /** Shown once this selector matches (the model has loaded); until then the card says it is loading. */
  ready?: string;
  /** Left out (and the counter adjusted) when the target does not appear; otherwise the card shows mid-screen. */
  optional?: boolean;
  /** Steps that only make sense together; one left out takes the others with it. */
  group?: string;
};

/**
 * The model the tour opens and the folders from the project's root down to it (root not included; empty: the
 * model is in the root folder; null: the way down cannot be shown, only the viewer opens the model).
 */
export type TourModel = { versionId: string; folders: { id: string; name: string }[] | null };

/** Menu pages the tour introduces after the viewer, when they are in the person's menu (#289 T3). */
export const TOUR_MODULE_PAGES = ["works", "issues", "forms", "coordination", "schedule", "contracts", "quantities"] as const;
/** Deeper than this the tour still works, but such a model is chosen only when there is no other. */
const PREFERRED_DEPTH = 5;

/**
 * The model the tour walks to: a ready, viewable IFC (latest version). The deepest folder path up to
 * PREFERRED_DEPTH wins, so a project's ISO 19650 folder structure is shown (DEMOTR: … / S16 / 01-Mimari);
 * ties keep the server's order (by folder path).
 */
export function pickTourModel<T extends { id: string; folderPath: string; derivativeStatus?: string | null; noPreview?: unknown; isLatest?: boolean }>(models: readonly T[]): T | null {
  const ready = models.filter((m) => m.derivativeStatus === "ready" && !m.noPreview && m.isLatest !== false);
  const depth = (m: T) => m.folderPath.split("/").filter((p) => p.trim()).length;
  let best: T | null = null;
  for (const m of ready) {
    if (!best) {
      best = m;
      continue;
    }
    const d = depth(m);
    const b = depth(best);
    const better = d <= PREFERRED_DEPTH ? b > PREFERRED_DEPTH || d > b : b > PREFERRED_DEPTH && d < b;
    if (better) best = m;
  }
  return best;
}

/** The tour's steps for this project and person. `menu`: the project menu entries shown (`to` values). */
export function buildTourSteps({ model, menu }: { model: TourModel | null; menu: ReadonlySet<string> }): TourStep[] {
  const steps: TourStep[] = [
    { id: "nav-today", route: "today", target: "nav-today", openNav: true, titleKey: "tour.steps.navToday.title", bodyKey: "tour.steps.navToday.body" },
    { id: "today-grid", route: "today", target: "today-grid", fallback: "today-page", titleKey: "tour.steps.todayGrid.title", bodyKey: "tour.steps.todayGrid.body" },
    { id: "nav-files", route: "files", target: "nav-files", openNav: true, titleKey: "tour.steps.navFiles.title", bodyKey: "tour.steps.navFiles.body" },
    {
      id: "files-tree",
      route: "files",
      target: "files-tree",
      fallback: "files-toolbar",
      titleKey: "tour.steps.filesTree.title",
      bodyKey: model?.folders?.length ? "tour.steps.filesTree.bodyModel" : "tour.steps.filesTree.body",
    },
    { id: "files-upload", route: "files", target: "files-upload", fallback: "files-toolbar", titleKey: "tour.steps.filesUpload.title", bodyKey: "tour.steps.filesUpload.body" },
  ];
  const viewer = model ? `viewer?v=${model.versionId}` : undefined;
  if (model?.folders) {
    const folders = model.folders;
    folders.forEach((f, i) => {
      steps.push({
        id: `folder-${i}`,
        route: "files",
        href: i === 0 ? "files" : `files/${folders[i - 1]!.id}`,
        target: `${FOLDER_TARGET}${f.id}`,
        click: true,
        group: MODEL_TOUR_GROUP,
        optional: true,
        values: { name: f.name },
        titleKey: "tour.steps.folder.title",
        bodyKey: i === folders.length - 1 ? "tour.steps.folder.bodyModel" : i === 0 ? "tour.steps.folder.bodyFirst" : "tour.steps.folder.bodyNext",
      });
    });
    const at = folders.length ? `files/${folders[folders.length - 1]!.id}` : "files";
    steps.push(
      { id: "docs-meta", route: "files", href: at, target: "docs-approval", fallback: "files-list", scroll: "end", group: MODEL_TOUR_GROUP, optional: true, titleKey: "tour.steps.docsMeta.title", bodyKey: "tour.steps.docsMeta.body" },
      { id: "open-model", route: "files", href: at, target: `${VERSION_TARGET}${model.versionId}`, fallback: "open-model", click: true, group: MODEL_TOUR_GROUP, optional: true, titleKey: "tour.steps.openModel.title", bodyKey: "tour.steps.openModel.body" },
    );
  }
  steps.push(
    { id: "nav-viewer", route: "viewer", href: viewer, target: "nav-viewer", openNav: true, titleKey: "tour.steps.navViewer.title", bodyKey: "tour.steps.navViewer.body" },
    { id: "viewer-models", route: "viewer", href: viewer, target: "viewer-models", titleKey: "tour.steps.viewerModels.title", bodyKey: "tour.steps.viewerModels.body" },
    {
      id: "viewer-hud",
      route: "viewer",
      href: viewer,
      target: "viewer-hud",
      // T5: with a model the step waits until it is in the scene, so the tour never ends on an empty viewer.
      ready: model ? '[data-tour="viewer-hud"][data-loaded]' : undefined,
      titleKey: "tour.steps.viewerHud.title",
      bodyKey: model ? "tour.steps.viewerHud.body" : "tour.steps.viewerHud.bodyEmpty",
    },
  );
  for (const page of TOUR_MODULE_PAGES) {
    if (!menu.has(page)) continue;
    steps.push({
      id: `nav-${page}`,
      target: `nav-${page}`,
      openNav: true,
      optional: true,
      titleKey: `tour.steps.modules.${page}.title` as OnboardingKey,
      bodyKey: `tour.steps.modules.${page}.body` as OnboardingKey,
    });
  }
  steps.push({
    id: "page-tours",
    target: `${CSS_TARGET}[data-testid="page-tour-start"]`,
    fallback: `${CSS_TARGET}.help-btn`,
    titleKey: "tour.steps.pageTours.title",
    bodyKey: "tour.steps.pageTours.body",
  });
  return steps;
}

/**
 * The steps left after step `index` turned out missing: that step, and its whole group when it has one.
 * Returns the new list and the index of the step to show next.
 */
export function dropTourStep(steps: readonly TourStep[], index: number): { steps: TourStep[]; index: number } {
  const group = steps[index]?.group;
  const drop = (s: TourStep, j: number) => j === index || (!!group && s.group === group);
  const removedBefore = steps.filter((s, j) => j < index && drop(s, j)).length;
  return { steps: steps.filter((s, j) => !drop(s, j)), index: index - removedBefore };
}

/** The tour was finished (its last step's Bitir): it never opens by itself again. */
export function isTourDone(): boolean {
  try {
    return localStorage.getItem(TOUR_STORAGE_KEY) === "done";
  } catch {
    return true;
  }
}

/** Closed before the end (Esc, Atla) this many times, the tour stops opening by itself (#289 T9). */
export const TOUR_MAX_CLOSES = 2;
const TOUR_SESSION_KEY = "cde.productTour.closedThisSession";

function closedCount(value: string | null): number {
  const m = /^closed:(\d+)$/.exec(value ?? "");
  return m ? Number(m[1]) : 0;
}

/**
 * Whether the first-visit tour opens by itself. Finishing it ends that for good; closing it early is not
 * "completed": it comes back in a later session (not in the same one), until it was closed TOUR_MAX_CLOSES times.
 */
export function shouldAutoStartTour(): boolean {
  try {
    const value = localStorage.getItem(TOUR_STORAGE_KEY);
    if (value === "done") return false;
    if (closedCount(value) >= TOUR_MAX_CLOSES) return false;
    return sessionStorage.getItem(TOUR_SESSION_KEY) !== "1";
  } catch {
    return false;
  }
}

export function markTourDone(): void {
  try {
    localStorage.setItem(TOUR_STORAGE_KEY, "done");
  } catch {
    // Private mode: the tour simply will not persist.
  }
}

/** Closed before the last step (Esc, Atla): not "done" (#289 T9). */
export function markTourClosed(): void {
  try {
    const value = localStorage.getItem(TOUR_STORAGE_KEY);
    if (value !== "done") localStorage.setItem(TOUR_STORAGE_KEY, `closed:${closedCount(value) + 1}`);
    sessionStorage.setItem(TOUR_SESSION_KEY, "1");
  } catch {
    // Private mode: the tour simply will not persist.
  }
}

function selectorFor(id: string): string {
  const escape = (value: string) => {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  };
  if (id.startsWith(CSS_TARGET)) return id.slice(CSS_TARGET.length);
  if (id.startsWith(FOLDER_TARGET)) return `[data-tour-folder-id="${escape(id.slice(FOLDER_TARGET.length))}"]`;
  if (id.startsWith(VERSION_TARGET)) return `[data-tour-version="${escape(id.slice(VERSION_TARGET.length))}"]`;
  return `[data-tour="${escape(id)}"]`;
}

export function visibleTourTarget(id: string): HTMLElement | null {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(selectorFor(id)));
  // A folder is both in the tree and in the list: the list row is the one to point at.
  if (id.startsWith(FOLDER_TARGET)) nodes.sort((a, b) => Number(!!a.closest(".docs-tree")) - Number(!!b.closest(".docs-tree")));
  for (const el of nodes) {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width >= 8 && r.height >= 8) return el;
  }
  return null;
}

export function scrollTourTarget(el: HTMLElement, mode?: TourStep["scroll"]) {
  const scroller = el.closest(".docs-list, .docs-cards-wrap") as HTMLElement | null;
  if (mode === "end" && scroller) scroller.scrollTo({ left: scroller.scrollWidth, behavior: "smooth" });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}
