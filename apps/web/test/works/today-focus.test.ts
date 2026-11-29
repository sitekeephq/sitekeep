import { describe, expect, it } from "vitest";
import { TODAY_MINE_GROUPS } from "@sitekeep/shared";
import { guessFocus, orderGroups } from "../../src/features/works/today-focus";

describe("Bugün by role (#207 §6)", () => {
  it("guesses the focus from the member's role names", () => {
    expect(guessFocus(["Şantiye Şefi"])).toBe("field");
    expect(guessFocus(["Saha Mühendisi"])).toBe("field");
    expect(guessFocus(["Kontrol Müşaviri"])).toBe("approver");
    expect(guessFocus(["İşveren Temsilcisi"])).toBe("approver");
    expect(guessFocus(["Mimari Tasarım"])).toBe("design");
    expect(guessFocus(["Düzenleyici"])).toBe("all");
    expect(guessFocus([])).toBe("all");
  });

  it("puts the focus groups first and keeps every group", () => {
    expect(orderGroups("field").slice(0, 2)).toEqual(["forms", "issues"]);
    expect(orderGroups("approver")[0]).toBe("tasks");
    for (const f of ["all", "field", "approver", "design"] as const) expect([...orderGroups(f)].sort()).toEqual([...TODAY_MINE_GROUPS].sort());
  });
});
