/**
 * Where a tour highlights and where its balloon goes (#289 T4), shared by the product tour and the page
 * tours. A target is never highlighted larger than the screen: a table is reduced to its header and first
 * rows, a tall block to its first row of children; the balloon goes beside the highlight, never on it.
 */

export type Rect = { top: number; left: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Side = "below" | "above" | "right" | "left";

/** Rows of a table (after its header) highlighted by a tour step. */
export const TOUR_TABLE_ROWS = 3;
/** A target taller than this share of the screen is reduced to its first part. */
const TALL = 0.5;
/** The highlight is never taller than this share of the screen. */
const MAX_HEIGHT = 0.5;

export function unionRects(rects: readonly Rect[]): Rect {
  const top = Math.min(...rects.map((r) => r.top));
  const left = Math.min(...rects.map((r) => r.left));
  const bottom = Math.max(...rects.map((r) => r.top + r.height));
  const right = Math.max(...rects.map((r) => r.left + r.width));
  return { top, left, width: right - left, height: bottom - top };
}

/** The part of `r` on the screen; at most MAX_HEIGHT of the screen tall (its top part). */
export function clampRect(r: Rect, viewport: Size): Rect {
  const top = Math.min(Math.max(0, r.top), viewport.height);
  const left = Math.min(Math.max(0, r.left), viewport.width);
  const bottom = Math.max(top, Math.min(viewport.height, r.top + r.height, top + viewport.height * MAX_HEIGHT));
  const right = Math.max(left, Math.min(viewport.width, r.left + r.width));
  return { top, left, width: right - left, height: bottom - top };
}

/**
 * Where the balloon goes so it does not cover the highlight: the first side in `prefer` (default below,
 * above, right, left) with room, clamped to the screen with a margin. With no free side (a highlight as
 * large as the screen) it goes to the screen edge farther from the highlight.
 */
export function placeBubble(target: Rect, bubble: Size, viewport: Size, prefer: readonly Side[] = ["below", "above", "right", "left"], gap = 12): { top: number; left: number } {
  const margin = 8;
  const clampLeft = (x: number) => Math.max(margin, Math.min(x, viewport.width - bubble.width - margin));
  const clampTop = (y: number) => Math.max(margin, Math.min(y, viewport.height - bubble.height - margin));
  for (const side of prefer) {
    if (side === "below") {
      const top = target.top + target.height + gap;
      if (top + bubble.height <= viewport.height - margin) return { top, left: clampLeft(target.left) };
    } else if (side === "above") {
      const top = target.top - gap - bubble.height;
      if (top >= margin) return { top, left: clampLeft(target.left) };
    } else if (side === "right") {
      const left = target.left + target.width + gap;
      if (left + bubble.width <= viewport.width - margin) return { top: clampTop(target.top), left };
    } else {
      const left = target.left - gap - bubble.width;
      if (left >= margin) return { top: clampTop(target.top), left };
    }
  }
  const middle = target.top + target.height / 2;
  const top = middle < viewport.height / 2 ? viewport.height - bubble.height - margin : margin;
  return { top: Math.max(margin, top), left: clampLeft(viewport.width - bubble.width - margin) };
}

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

function shown(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** The elements a step really points at inside `el`: a table's header and first rows, a tall block's first row. */
function focusParts(el: Element, depth = 0): Element[] {
  if (el instanceof HTMLTableElement) {
    const rows = Array.from(el.tBodies[0]?.rows ?? []).filter(shown).slice(0, TOUR_TABLE_ROWS);
    if (!rows.length) return [];
    return [...(el.tHead && shown(el.tHead) ? [el.tHead] : []), ...rows];
  }
  const r = el.getBoundingClientRect();
  if (depth > 3 || r.height <= window.innerHeight * TALL) return [];
  const kids = Array.from(el.children).filter(shown);
  if (!kids.length) return [];
  if (kids.length === 1) {
    const inner = focusParts(kids[0]!, depth + 1);
    return inner.length ? inner : [];
  }
  const first = kids[0]!.getBoundingClientRect();
  // Children starting on the first "line" (cards side by side), or within the first part of the screen.
  const limit = first.top + Math.max(first.height, window.innerHeight * 0.25);
  return kids.filter((k) => k.getBoundingClientRect().top < limit);
}

/** The element to scroll into view before the step is measured. */
export function focusAnchor(el: Element): Element {
  return focusParts(el)[0] ?? el;
}

/** The highlighted area of `el` on the screen (see the file comment). */
export function focusRect(el: Element, pad = 0): Rect {
  const parts = focusParts(el);
  const r = parts.length ? unionRects(parts.map(rectOf)) : rectOf(el);
  return clampRect({ top: r.top - pad, left: r.left - pad, width: r.width + pad * 2, height: r.height + pad * 2 }, { width: window.innerWidth, height: window.innerHeight });
}
