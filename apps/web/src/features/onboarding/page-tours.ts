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

function steps(module: string, extra: PageTourStep[] = []): PageTourStep[] {
  return [
    { targets: TITLE, titleKey: `pageTour.${module}.title` as PageTourKey, bodyKey: `pageTour.${module}.body` as PageTourKey },
    { targets: PRIMARY, titleKey: "pageTour.common.create.title", bodyKey: `pageTour.${module}.create` as PageTourKey },
    { targets: FILTERS, titleKey: "pageTour.common.filters.title", bodyKey: "pageTour.common.filters.body" },
    { targets: LIST, titleKey: "pageTour.common.list.title", bodyKey: `pageTour.${module}.list` as PageTourKey },
    ...extra,
  ];
}

/** Page tours by the project section (the path segment after /projects/:pid/). */
export const PAGE_TOURS: Readonly<Record<string, PageTourStep[]>> = {
  works: steps("works"),
  issues: steps("issues"),
  reviews: steps("reviews"),
  sheets: steps("sheets"),
  "delivery-plan": steps("deliveryPlan"),
  coordination: steps("coordination"),
  reports: steps("reports"),
  files: [
    { targets: ['[data-tour="files-tree"]'], titleKey: "pageTour.files.tree.title", bodyKey: "pageTour.files.tree.body" },
    { targets: ['[data-tour="files-upload"]'], titleKey: "pageTour.files.upload.title", bodyKey: "pageTour.files.upload.body" },
    { targets: ['[data-tour="files-toolbar"]'], titleKey: "pageTour.common.filters.title", bodyKey: "pageTour.files.toolbar" },
    { targets: ['[data-tour="files-list"]'], titleKey: "pageTour.common.list.title", bodyKey: "pageTour.files.list" },
  ],
  viewer: [
    { targets: ['[data-tour="viewer-models"]'], titleKey: "pageTour.viewer.models.title", bodyKey: "pageTour.viewer.models.body" },
    { targets: ['[data-tour="viewer-hud"]'], titleKey: "pageTour.viewer.hud.title", bodyKey: "pageTour.viewer.hud.body" },
    { targets: [".vt-rail", ".vt-cube-host"], titleKey: "pageTour.viewer.tools.title", bodyKey: "pageTour.viewer.tools.body" },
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

type Rect = { top: number; left: number; width: number; height: number };

/**
 * Where the bubble goes so it never covers the step's target: below it when there is room, else above, else
 * beside; clamped to the viewport with a margin.
 */
export function bubblePosition(target: Rect, bubble: { width: number; height: number }, viewport: { width: number; height: number }, gap = 12): { top: number; left: number } {
  const margin = 8;
  const clampLeft = (x: number) => Math.max(margin, Math.min(x, viewport.width - bubble.width - margin));
  const clampTop = (y: number) => Math.max(margin, Math.min(y, viewport.height - bubble.height - margin));
  const below = target.top + target.height + gap;
  if (below + bubble.height <= viewport.height - margin) return { top: below, left: clampLeft(target.left) };
  const above = target.top - gap - bubble.height;
  if (above >= margin) return { top: above, left: clampLeft(target.left) };
  const right = target.left + target.width + gap;
  if (right + bubble.width <= viewport.width - margin) return { top: clampTop(target.top), left: right };
  const left = target.left - gap - bubble.width;
  if (left >= margin) return { top: clampTop(target.top), left };
  // No free side (a target as large as the screen): the bottom corner.
  return { top: viewport.height - bubble.height - margin, left: clampLeft(viewport.width - bubble.width - margin) };
}
