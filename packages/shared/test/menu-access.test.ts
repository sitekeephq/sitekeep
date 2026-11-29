import { describe, expect, it } from "vitest";
import { MENU_OTHERS, menuKeyOfPath, menuLevel, menuState } from "../src/index.js";

describe("menu access (#207 P2)", () => {
  const settings = { hidden: ["reports"], access: { issues: { r1: "view" as const, [MENU_OTHERS]: "none" as const }, works: { r1: "none" as const } } };

  it("takes the most permissive level of the member's roles; others and no role use '*'", () => {
    expect(menuLevel(settings, "issues", ["r1"], false)).toBe("view");
    expect(menuLevel(settings, "issues", ["r2"], false)).toBe("none");
    expect(menuLevel(settings, "issues", [], false)).toBe("none");
    expect(menuLevel(settings, "works", ["r1", "r2"], false)).toBe("edit");
    expect(menuLevel(settings, "works", ["r1"], false)).toBe("none");
    expect(menuLevel(settings, "reports", ["r1"], false)).toBe("none");
  });

  it("never restricts project administrators nor the always-on entries", () => {
    expect(menuLevel(settings, "issues", [], true)).toBe("edit");
    expect(menuLevel({ hidden: ["files"], access: { files: { [MENU_OTHERS]: "none" } } }, "files", [], false)).toBe("edit");
  });

  it("lists hidden and read-only entries for the caller", () => {
    expect(menuState(settings, ["r1"], false)).toEqual({ hidden: ["reports", "works"], readOnly: ["issues"], shown: [] });
    expect(menuState(settings, [], true)).toEqual({ hidden: ["reports"], readOnly: [], shown: [] });
    expect(menuState(undefined, [], false)).toEqual({ hidden: [], readOnly: [], shown: [] });
  });

  it("maps API paths to menu entries", () => {
    expect(menuKeyOfPath("issues/:id")).toBe("issues");
    expect(menuKeyOfPath("bcf/import")).toBe("issues");
    expect(menuKeyOfPath("work-types")).toBe("works");
    expect(menuKeyOfPath("assets/:id")).toBe("assets");
    expect(menuKeyOfPath("folders/:fid/contents")).toBeNull();
    expect(menuKeyOfPath("schedule/activities", ["schedule"])).toBe("schedule");
    expect(menuKeyOfPath("schedule/activities")).toBeNull();
  });
});
