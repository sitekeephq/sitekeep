/**
 * Short tours per module (#207 P3): 3–5 steps about the page the person is on. Unlike the first-run product
 * tour (tour.ts) a page tour never moves to another page; a step whose target is not on the page is skipped.
 * Targets are CSS selectors tried in order, inside the project page (`.project-outlet`).
 */
import type { ParseKeys } from "i18next";

export type PageTourKey = ParseKeys<"onboarding">;

export interface PageTourStep {
  /** Selectors tried in order; the first visible match is highlighted. */
  targets: string[];
  titleKey: PageTourKey;
  bodyKey: PageTourKey;
}

const TITLE = [".project-outlet h1", ".project-outlet h2", ".project-outlet .page-head", ".project-outlet .page"];
const PRIMARY = [".project-outlet .page-head button.primary", ".project-outlet .toolbar button.primary", ".project-outlet button.primary"];
const FILTERS = [".project-outlet input[type=search]", ".project-outlet .filters", ".project-outlet .toolbar", ".project-outlet select"];
const LIST = [".project-outlet table", ".project-outlet .list", ".project-outlet .card"];

/**
 * The common four steps of a module page. `action`: the page's main button is not "new record" (Geri Yükle,
 * İçe Aktar…), so its step has its own title (`pageTour.<module>.actionTitle`). `list`: page-specific list targets.
 */
function steps(module: string, opts: { action?: boolean; list?: string[]; extra?: PageTourStep[] } = {}): PageTourStep[] {
  return [
    { targets: TITLE, titleKey: `pageTour.${module}.title` as PageTourKey, bodyKey: `pageTour.${module}.body` as PageTourKey },
    {
      targets: PRIMARY,
      titleKey: (opts.action ? `pageTour.${module}.actionTitle` : "pageTour.common.create.title") as PageTourKey,
      bodyKey: `pageTour.${module}.create` as PageTourKey,
    },
    { targets: FILTERS, titleKey: "pageTour.common.filters.title", bodyKey: "pageTour.common.filters.body" },
    { targets: [...(opts.list ?? []), ...LIST], titleKey: "pageTour.common.list.title", bodyKey: `pageTour.${module}.list` as PageTourKey },
    ...(opts.extra ?? []),
  ];
}

/**
 * Page tours by the project section (the path segment after /projects/:pid/): every menu page has one
 * (#289 T6), module pages included; a module that is off has no page, so its tour is never offered.
 */
export const PAGE_TOURS: Readonly<Record<string, PageTourStep[]>> = {
  today: [
    { targets: TITLE, titleKey: "pageTour.today.title", bodyKey: "pageTour.today.body" },
    { targets: [".project-outlet .today-summary"], titleKey: "pageTour.today.summary.title", bodyKey: "pageTour.today.summary.body" },
    { targets: ['[data-tour="today-grid"]'], titleKey: "pageTour.today.cards.title", bodyKey: "pageTour.today.cards.body" },
    { targets: PRIMARY, titleKey: "pageTour.common.create.title", bodyKey: "pageTour.today.create" },
  ],
  works: steps("works"),
  issues: steps("issues"),
  reviews: steps("reviews"),
  sheets: steps("sheets"),
  "delivery-plan": steps("deliveryPlan"),
  forms: steps("forms"),
  photos: steps("photos", { action: true, list: [".project-outlet .photo-grid"] }),
  coordination: steps("coordination"),
  "param-changes": steps("paramChanges"),
  schedule: steps("schedule", { action: true }),
  contracts: steps("contracts"),
  quantities: steps("quantities", { action: true }),
  locations: steps("locations", { action: true }),
  assets: steps("assets"),
  reports: steps("reports"),
  bridges: steps("bridges"),
  spec: steps("spec", { action: true }),
  deleted: steps("deleted", { action: true }),
  settings: [
    { targets: TITLE, titleKey: "pageTour.settings.title", bodyKey: "pageTour.settings.body" },
    { targets: [".project-outlet .settings-tabs"], titleKey: "pageTour.settings.tabs.title", bodyKey: "pageTour.settings.tabs.body" },
    { targets: PRIMARY, titleKey: "pageTour.settings.actionTitle", bodyKey: "pageTour.settings.create" },
    { targets: LIST, titleKey: "pageTour.common.list.title", bodyKey: "pageTour.settings.list" },
  ],
  "sistem-durumu": steps("systemStatus", { action: true }),
  "forma-esitleme": steps("formaSync", { action: true }),
  delegations: steps("delegations"),
  "notify-rules": steps("notifyRules", { action: true }),
  files: [
    { targets: ['[data-tour="files-tree"]'], titleKey: "pageTour.files.tree.title", bodyKey: "pageTour.files.tree.body" },
    { targets: ['[data-tour="files-upload"]'], titleKey: "pageTour.files.upload.title", bodyKey: "pageTour.files.upload.body" },
    { targets: ['[data-tour="files-toolbar"]'], titleKey: "pageTour.common.filters.title", bodyKey: "pageTour.files.toolbar" },
    { targets: ['[data-tour="files-list"]'], titleKey: "pageTour.common.list.title", bodyKey: "pageTour.files.list" },
  ],
  viewer: [
    { targets: ['[data-tour="viewer-models"]'], titleKey: "pageTour.viewer.models.title", bodyKey: "pageTour.viewer.models.body" },
    { targets: ['[data-tour="viewer-hud"]'], titleKey: "pageTour.viewer.hud.title", bodyKey: "pageTour.viewer.hud.body" },
    // T5: without a model the rail and cube are not there yet; the scene itself still is.
    { targets: [".vt-rail", ".vt-cube-host", ".viewer-container"], titleKey: "pageTour.viewer.tools.title", bodyKey: "pageTour.viewer.tools.body" },
  ],
};

/** Starts the current page's tour (the help panel's "Sayfa turunu başlat"); PageTourButton listens. */
export const PAGE_TOUR_EVENT = "sitekeep:page-tour";

export function pageTourFor(section: string): PageTourStep[] | null {
  return PAGE_TOURS[section] ?? null;
}

export function pageTourStorageKey(userId: string, section: string): string {
  return `cde.pageTour.v1.${userId}.${section}`;
}

/** Balloon placement, shared with the product tour (tour-geometry.ts). */
export { placeBubble as bubblePosition } from "./tour-geometry";
