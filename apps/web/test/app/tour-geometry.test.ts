import { describe, expect, it } from "vitest";
import { clampRect, placeBubble, unionRects, type Rect } from "../../src/features/onboarding/tour-geometry";

const overlaps = (a: Rect, b: Rect) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

describe("tour geometry (#289 T4)", () => {
  const desktop = { width: 1280, height: 800 };
  const phone = { width: 390, height: 844 };

  it("never highlights more than the screen", () => {
    // The İşler list: 2584 px tall, wider than the screen.
    const r = clampRect({ top: 120, left: 240, width: 1400, height: 2584 }, desktop);
    expect(r.top).toBe(120);
    expect(r.left + r.width).toBeLessThanOrEqual(desktop.width);
    expect(r.height).toBeLessThanOrEqual(desktop.height * 0.5);
    // Partly above the screen.
    const up = clampRect({ top: -300, left: 0, width: 300, height: 500 }, desktop);
    expect(up.top).toBe(0);
    expect(up.height).toBe(200);
  });

  it("joins a table's first rows into one highlight", () => {
    expect(unionRects([
      { top: 100, left: 20, width: 800, height: 40 },
      { top: 140, left: 20, width: 800, height: 36 },
      { top: 176, left: 20, width: 820, height: 36 },
    ])).toEqual({ top: 100, left: 20, width: 820, height: 112 });
  });

  it("puts the balloon beside the highlight, inside the screen", () => {
    const bubble = { width: 360, height: 200 };
    for (const [vp, target] of [
      [desktop, { top: 80, left: 12, width: 200, height: 36 }],
      [desktop, { top: 120, left: 240, width: 1000, height: 400 }],
      [desktop, { top: 700, left: 900, width: 360, height: 60 }],
      [phone, { top: 10, left: 10, width: 200, height: 40 }],
      [phone, { top: 760, left: 10, width: 300, height: 60 }],
    ] as const) {
      const p = placeBubble(target, bubble, vp);
      expect(p.left).toBeGreaterThanOrEqual(0);
      expect(p.left + bubble.width).toBeLessThanOrEqual(vp.width);
      expect(p.top + bubble.height).toBeLessThanOrEqual(vp.height);
      expect(overlaps({ ...p, ...bubble }, target), JSON.stringify(target)).toBe(false);
    }
  });

  it("a menu entry gets the balloon to its right (not over the page's first card)", () => {
    const nav = { top: 90, left: 8, width: 210, height: 36 };
    const p = placeBubble(nav, { width: 360, height: 200 }, desktop, ["right", "below", "above", "left"]);
    expect(p.left).toBeGreaterThanOrEqual(nav.left + nav.width);
  });

  it("with no free side, the balloon goes to the screen edge away from the highlight", () => {
    const bubble = { width: 340, height: 160 };
    const low = placeBubble({ top: 150, left: 0, width: 390, height: 650 }, bubble, phone);
    expect(low.top).toBe(8);
    const high = placeBubble({ top: 20, left: 0, width: 390, height: 700 }, bubble, phone);
    expect(high.top + bubble.height).toBe(phone.height - 8);
  });
});
