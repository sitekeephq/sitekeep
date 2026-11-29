import { describe, expect, it } from "vitest";
import { GLOSSARY, HELP_PAGES, helpPageFor } from "../../src/app/layout/HelpPanel";
import { GO_KEYS } from "../../src/app/layout/Shortcuts";
import { i18n } from "../../src/i18n";

describe("help panel (#207 §8)", () => {
  it("finds the page from the address", () => {
    expect(helpPageFor("/projects/p1/issues/abc")).toBe("issues");
    expect(helpPageFor("/projects/p1")).toBe("today");
    expect(helpPageFor("/projects/p1/view/v1")).toBe("files");
    expect(helpPageFor("/home")).toBe("home");
    expect(helpPageFor("/projects/p1/quantities")).toBe("general");
  });

  it("has a title, a text and at least one tip for every page, in both languages", async () => {
    for (const lang of ["tr", "en"]) {
      const t = i18n.getFixedT(lang, "onboarding");
      for (const page of [...HELP_PAGES, "general"]) {
        for (const key of ["title", "body", "tip1"]) {
          const text = t(`help.pages.${page}.${key}` as never, { defaultValue: "" }) as string;
          expect(text, `${lang} help.pages.${page}.${key}`).not.toBe("");
        }
      }
      for (const g of GLOSSARY) expect(t(`help.glossary.${g}.text` as never)).not.toContain("help.glossary");
    }
  });

  it("gives each G shortcut its own letter", () => {
    expect(new Set(GO_KEYS.map((g) => g.key)).size).toBe(GO_KEYS.length);
  });
});
