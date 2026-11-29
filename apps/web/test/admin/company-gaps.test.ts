import { describe, expect, it } from "vitest";
import { companyGaps } from "../../src/features/admin/company-projects";

describe("companyGaps (#207: warn when codes or firms are missing)", () => {
  it("lists companies without a code and counts active people without a company", () => {
    const gaps = companyGaps(
      [
        { id: "a", name: "Alfa", code: "ALF" },
        { id: "b", name: "Beta", code: null },
      ],
      [{ companyId: "a" }, { companyId: null }, { companyId: undefined }, { companyId: null, disabled: true }],
    );
    expect(gaps.withoutCode.map((c) => c.id)).toEqual(["b"]);
    expect(gaps.peopleWithoutCompany).toBe(2);
  });

  it("reports nothing when everything is set", () => {
    expect(companyGaps([{ id: "a", name: "Alfa", code: "ALF" }], [{ companyId: "a" }])).toEqual({ withoutCode: [], peopleWithoutCompany: 0 });
  });
});
