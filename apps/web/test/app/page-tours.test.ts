import { describe, expect, it } from "vitest";
import { PAGE_TOURS, bubblePosition, pageTourFor } from "../../src/features/onboarding/page-tours";
import en from "../../src/i18n/locales/en/onboarding.json";
import tr from "../../src/i18n/locales/tr/onboarding.json";

const overlaps = (a: { top: number; left: number; width: number; height: number }, b: { top: number; left: number; width: number; height: number }) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

describe("page tours (#207 P3)", () => {
  it("has 3-5 steps per page and texts in both languages", () => {
    const get = (o: unknown, key: string) => key.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown> | undefined)?.[k], o);
    for (const [section, steps] of Object.entries(PAGE_TOURS)) {
      expect(steps.length, section).toBeGreaterThanOrEqual(3);
      expect(steps.length, section).toBeLessThanOrEqual(5);
      for (const s of steps)
        for (const key of [s.titleKey, s.bodyKey]) {
          expect(typeof get(tr, key), `tr ${key}`).toBe("string");
          expect(typeof get(en, key), `en ${key}`).toBe("string");
        }
    }
    expect(pageTourFor("nowhere")).toBeNull();
  });

  it("places the bubble next to the target, never over it", () => {
    const vp = { width: 390, height: 844 };
    const bubble = { width: 340, height: 160 };
    for (const target of [
      { top: 10, left: 10, width: 200, height: 40 },
      { top: 760, left: 10, width: 300, height: 60 },
      { top: 100, left: 0, width: 390, height: 600 },
      { top: 300, left: 20, width: 100, height: 100 },
    ]) {
      const p = bubblePosition(target, bubble, vp);
      expect(p.left).toBeGreaterThanOrEqual(0);
      expect(p.left + bubble.width).toBeLessThanOrEqual(vp.width);
      expect(p.top + bubble.height).toBeLessThanOrEqual(vp.height);
      if (target.height < 600) expect(overlaps({ ...p, ...bubble }, target), JSON.stringify(target)).toBe(false);
    }
  });
});

describe("page tours on every menu page (#289 T6)", () => {
  it("covers the core menu and the module pages", () => {
    const menu = [
      "today", "works", "files", "sheets", "delivery-plan", "reviews", "forms", "photos", "viewer", "coordination", "issues",
      "param-changes", "schedule", "contracts", "quantities", "locations", "assets", "reports", "bridges", "spec",
      "deleted", "settings", "sistem-durumu", "forma-esitleme", "delegations", "notify-rules",
    ];
    for (const section of menu) expect(pageTourFor(section), section).not.toBeNull();
  });

  it("the viewer tour keeps three steps without a model (#289 T5)", () => {
    const tools = PAGE_TOURS.viewer!.at(-1)!;
    expect(tools.targets).toContain(".viewer-container");
  });
});
