import { describe, expect, it } from "vitest";
import { browserLanguage } from "../../src/i18n";

// A visitor with no stored choice (share link page, sign-in page) gets the browser's language (docs/architecture/i18n.md).
describe("browserLanguage", () => {
  it("takes the first language of the list that the interface offers", () => {
    expect(browserLanguage(["tr-TR", "en-US"])).toBe("tr");
    expect(browserLanguage(["de-DE", "tr", "en"])).toBe("tr");
    expect(browserLanguage(["en-GB", "tr-TR"])).toBe("en");
  });
  it("is null when none is offered, so the default applies", () => {
    expect(browserLanguage(["de-DE", "fr"])).toBeNull();
    expect(browserLanguage([])).toBeNull();
  });
});
