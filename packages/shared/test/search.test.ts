import { describe, expect, it } from "vitest";
import {
  checkSearchQuery,
  cleanExcerpt,
  SEARCH_EMPTY_VALUE,
  searchFilterCount,
  formatSearchQuery,
  highlightParts,
  parseSearchQuery,
  searchParamsFromQuery,
  searchParamsToQuery,
  searchTerms,
  isCodeTerm,
  termLikeBody,
  termLikePattern,
  type DocSearchParams,
} from "../src/index.js";

const f = (q: string) => formatSearchQuery(parseSearchQuery(q));

describe("search query language", () => {
  it("ANDs words and honours AND / OR / NOT and parentheses", () => {
    expect(f("kolon kiriş")).toBe("kolon AND kiriş");
    expect(f("kolon AND kiriş")).toBe("kolon AND kiriş");
    expect(f("kolon OR kiriş")).toBe("kolon OR kiriş");
    expect(f("a b OR c")).toBe("(a AND b) OR c");
    expect(f("a (b OR c)")).toBe("a AND (b OR c)");
    expect(f("statik NOT taslak")).toBe("statik AND NOT taslak");
    expect(f("NOT (a OR b)")).toBe("NOT (a OR b)");
    expect(f("kat VEYA bodrum DEĞİL çatı")).toBe("kat OR (bodrum AND NOT çatı)");
  });

  it("keeps lower-case operator words as words", () => {
    expect(f("kat or bodrum")).toBe("kat AND or AND bodrum");
    expect(f("ve")).toBe("ve");
  });

  it("keeps quoted phrases and wildcards", () => {
    expect(f('"zemin etüdü" rapor*')).toBe('"zemin etüdü" AND rapor*');
    expect(parseSearchQuery('"DOC-01-A"')).toEqual({ kind: "term", text: "DOC-01-A", phrase: true });
    expect(termLikePattern("P01*")).toBe("%p01%%");
    expect(termLikePattern("100%_x")).toBe("%100\\%\\_x%");
    expect(termLikePattern("KİRİŞ")).toBe("%kiriş%");
  });

  it("keeps unquoted codes as one term, any separator matching any other", () => {
    expect(f("DOC-01-A")).toBe("DOC-01-A");
    expect(f("K-401 OR K-301")).toBe("K-401 OR K-301");
    expect(f("MBE_ARC.dwg")).toBe("MBE_ARC.dwg");
    expect(f("DOC-*")).toBe("DOC");
    expect(f("-*-DOC-01-")).toBe("NOT DOC-01");
    expect(f("2D-K-40*")).toBe("2D-K-40*");
    expect(isCodeTerm("K-401")).toBe(true);
    expect(isCodeTerm("zemin etüdü")).toBe(false);
    expect(termLikePattern("K-401")).toBe("%k_401%");
    expect(termLikePattern("2D-K-40*")).toBe("%2d_k_40%%");
    expect(termLikeBody("MBE_ARC.dwg")).toBe("mbe_arc_dwg");
  });

  it("reads a leading minus as NOT", () => {
    expect(f("S02 -K-401")).toBe("S02 AND NOT K-401");
    expect(f('kolon -"zemin etüdü"')).toBe('kolon AND NOT "zemin etüdü"');
    expect(f("kolon -(a OR b)")).toBe("kolon AND NOT (a OR b)");
    expect(f("--")).toBe("");
  });

  it("reports queries it cannot read", () => {
    expect(checkSearchQuery("kolon")).toBeNull();
    expect(checkSearchQuery("")).toBeNull();
    expect(checkSearchQuery("a OR (b NOT c)")).toBeNull();
    expect(checkSearchQuery("NOT a")).toBeNull();
    expect(checkSearchQuery("AND")).toEqual({ error: "operator", token: "AND" });
    expect(checkSearchQuery("a OR")).toEqual({ error: "operator", token: "OR" });
    expect(checkSearchQuery("OR a")).toEqual({ error: "operator", token: "OR" });
    expect(checkSearchQuery("a NOT")).toEqual({ error: "operator", token: "NOT" });
    expect(checkSearchQuery("((")).toEqual({ error: "parens", token: "(" });
    expect(checkSearchQuery("a ) b")).toEqual({ error: "parens", token: ")" });
    expect(checkSearchQuery("()")).toEqual({ error: "parens", token: "()" });
    expect(checkSearchQuery("*")).toEqual({ error: "empty" });
  });

  it("tolerates broken input", () => {
    expect(parseSearchQuery("")).toBeNull();
    expect(parseSearchQuery("   ()  ")).toBeNull();
    expect(f("a OR")).toBe("a");
    expect(f("(a b")).toBe("a AND b");
    expect(f("a ) b")).toBe("a AND b");
    expect(f("NOT")).toBe("");
    expect(f('"open phrase')).toBe('"open phrase"');
  });

  it("lists positive terms for highlighting", () => {
    expect(searchTerms(parseSearchQuery("kolon OR (kiriş NOT taslak) NOT NOT x"))).toEqual(["kolon", "kiriş", "x"]);
  });
});

describe("highlight and excerpts", () => {
  it("highlights Turkish-insensitive and wildcard pieces", () => {
    const parts = highlightParts("KİRİŞ detay kırış", ["kiriş"]);
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(["KİRİŞ", "kırış"]);
    expect(highlightParts("P01.02 rev", ["p0*02"]).filter((p) => p.hit).map((p) => p.text)).toEqual(["P0", "02"]);
    expect(highlightParts("abc", [])).toEqual([{ text: "abc", hit: false }]);
  });

  it("cleans tags and entities from excerpts", () => {
    expect(cleanExcerpt('<w:t xml:space="preserve">Zemin</w:t><w:t>&amp; temel</w:t>\f s')).toBe("Zemin & temel s");
    expect(cleanExcerpt("a < b and c > d")).toBe("a < b and c > d");
  });
});

describe("multi-value parameters (#191)", () => {
  it("round-trips several attribute values, the empty choice and the latest revision", () => {
    const p: DocSearchParams = { attrValues: { Disiplin: ["MİMARİ", "A,B", SEARCH_EMPTY_VALUE] }, latestRevision: true, group: true };
    const qs = searchParamsToQuery(p);
    expect(qs.getAll("attrIn.Disiplin")).toEqual(["MİMARİ", "A,B", SEARCH_EMPTY_VALUE]);
    const back: Record<string, string | string[]> = {};
    for (const k of new Set(qs.keys())) back[k] = qs.getAll(k).length > 1 ? qs.getAll(k) : qs.get(k)!;
    expect(searchParamsFromQuery(back)).toEqual(p);
    expect(searchFilterCount(p)).toBe(2);
  });
});

describe("search parameters", () => {
  it("round-trips through the query string", () => {
    const p: DocSearchParams = {
      q: "kolon",
      content: false,
      folderIds: ["a", "b"],
      subfolders: false,
      ext: ["pdf", "dwg"],
      attrs: { Disiplin: "MİM" },
      states: ["wip", "published"],
      suitability: ["S2"],
      revision: "P01*",
      uploadedBy: ["u1"],
      companies: ["c1"],
      updatedFrom: "2026-01-01",
      updatedTo: "2026-02-01",
      addedFrom: "2026-01-05",
      version: "2-5",
      review: ["approved", "none"],
      locked: true,
      trash: true,
      sort: "date",
      dir: "desc",
      offset: 50,
      limit: 25,
    };
    const qs = searchParamsToQuery(p);
    expect(searchParamsFromQuery(Object.fromEntries(qs.entries()))).toEqual(p);
  });

  it("drops unknown enum values", () => {
    expect(searchParamsFromQuery({ state: "wip,bogus", review: "x", sort: "weird", ext: ".PDF" })).toEqual({ states: ["wip"], ext: ["pdf"] });
  });
});
