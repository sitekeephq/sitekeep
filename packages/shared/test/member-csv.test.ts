import { describe, expect, it } from "vitest";
import { csvCell, parseMemberCsv, toCsv } from "../src/index.js";

const opts = {
  companies: [{ id: "c1", name: "Yüklenici A.Ş.", code: "YUK" }],
  roles: [{ id: "r1", name: "Editör" }, { id: "r2", name: "Görüntüleyici" }],
};

describe("parseMemberCsv", () => {
  it("reads rows, matching firms and roles without case or accents", () => {
    const r = parseMemberCsv("E-posta;Ad Soyad;Firma;Rol\nA@x.com;Ali;yuk;editor, goruntuleyici\n", opts);
    expect(r.fileError).toBeNull();
    expect(r.rows[0]).toMatchObject({ email: "a@x.com", name: "Ali", companyId: "c1", roleIds: ["r1", "r2"], errors: [] });
  });
  it("flags bad, duplicate and unknown values per row and never drops them", () => {
    const r = parseMemberCsv("email,firma,rol\nnope,Bilinmeyen,Yok\na@x.com,,\nA@x.com,,\n", opts);
    expect(r.rows.map((x) => x.errors.map((e) => e.code))).toEqual([["emailInvalid", "companyUnknown", "roleUnknown"], [], ["emailDuplicate"]]);
  });
  it("needs an e-mail column and, when asked, a password", () => {
    expect(parseMemberCsv("ad\nx", opts).fileError).toBe("noEmailColumn");
    expect(parseMemberCsv("", opts).fileError).toBe("empty");
    expect(parseMemberCsv("email\na@x.com", { ...opts, requirePassword: true }).rows[0]!.errors[0]!.code).toBe("passwordMissing");
  });
  it("caps the number of rows", () => {
    const text = "email\n" + Array.from({ length: 501 }, (_, i) => `u${i}@x.com`).join("\n");
    expect(parseMemberCsv(text, opts).fileError).toBe("tooManyRows");
  });
});

describe("csv output", () => {
  it("quotes and neutralises formulas", () => {
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(toCsv([["a", 1]])).toBe("﻿a;1\r\n");
  });
});
