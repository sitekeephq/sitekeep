import { describe, expect, it } from "vitest";
import { pagePattern } from "../../src/shared/lib/usage";

describe("usage page patterns (#207 §11)", () => {
  it("keeps the page, never ids or search text", () => {
    expect(pagePattern("/projects/3f2a9c1e-0b6c-4d2a-9e1f-0a1b2c3d4e5f/issues/9c1d0e2f-1111-2222-3333-444455556666")).toBe("projects/:id/issues/:id");
    expect(pagePattern("/projects/3f2a9c1e/files/abc123?q=ali%20veli")).toBe("projects/:id/files/:id");
    expect(pagePattern("/home")).toBe("home");
    expect(pagePattern("/")).toBe("home");
    expect(pagePattern("/administration")).toBe("administration");
    expect(pagePattern("/projects/p/view/Çizim.pdf")).toBe("projects/p/view/:id");
  });
});
