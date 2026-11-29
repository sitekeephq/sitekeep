/**
 * Texts the server stores as data are kept as key + parameters and shown in the reader's language;
 * rows written before (plain Turkish text) still show as stored (#289 A2).
 */
import { describe, expect, it } from "vitest";
import { shownOutcomeLabel } from "@sitekeep/shared";
import { msg } from "../../src/i18n/index.js";
import { eventColumns, eventDetails, eventMessage } from "../../src/works/work-core.js";
import { shownVersionComment, versionComment } from "../../src/modules/documents/mapper.js";
import { renderStoredText, storedText } from "../../src/jobs/job-text.js";

describe("stored texts in the reader's language", () => {
  it("work events: a Msg is stored with the installation-language text and rendered when read", () => {
    const cols = eventColumns(msg("works:events.revising", { rev: 2 }), { rev: 2 });
    expect(cols.message).toBe("Rev 2 hazırlanıyor"); // tests run as a Turkish installation
    const row = { kind: "revised", ...cols };
    expect(eventMessage(row, "en")).toBe("Rev 2 in preparation");
    expect(eventMessage(row, "tr")).toBe("Rev 2 hazırlanıyor");
    expect(eventDetails(cols.details)).toEqual({ rev: 2 });
    // Plural keys and older rows.
    expect(eventMessage({ kind: "submitted", ...eventColumns(msg("works:events.itemsSubmitted", { count: 3 }), null) }, "en")).toBe("3 items sent for approval");
    expect(eventMessage({ kind: "revised", message: "Rev 1 hazırlanıyor", details: { rev: 1 } }, "en")).toBe("Rev 1 hazırlanıyor");
    // People's comments stay as typed.
    expect(eventColumns("Teşekkürler", null)).toEqual({ message: "Teşekkürler", details: null });
  });

  it("decided events and revisions: a default outcome label follows the reader, a template's own label stays", () => {
    expect(eventMessage({ kind: "decided", message: "Onaylandı", details: { outcome: "approved" } }, "en")).toBe("Approved");
    expect(eventMessage({ kind: "decided", message: "Approved", details: { outcome: "approved" } }, "tr")).toBe("Onaylandı");
    expect(eventMessage({ kind: "decided", message: "A Kodu", details: { outcome: "approved" } }, "en")).toBe("A Kodu");
    expect(shownOutcomeLabel("Şartlı Onaylandı", "approved_with_comments", "en")).toBe("Approved with Comments");
    expect(shownOutcomeLabel("Revize Et ve Tekrar Gönder", "revise_resubmit", "en")).toBe("Revise and Resubmit");
    expect(shownOutcomeLabel(null, "approved", "en")).toBeNull();
  });

  it("version comments the system writes follow the reader; typed ones stay", () => {
    const c = versionComment(msg("works:versionComments.cover", { number: "PKF-GF-0001" }));
    expect(c.comment).toBe("PKF-GF-0001 gönderim formu kapak sayfası");
    expect(shownVersionComment(c, "en")).toBe("PKF-GF-0001 transmittal cover page");
    expect(shownVersionComment({ comment: "Revize çizim", commentMsg: null }, "en")).toBe("Revize çizim");
  });

  it("worker texts (IDS) are rendered when read, nested parameters too; plain text passes", () => {
    const jt = (key: string, params: Record<string, string | number> = {}) => `⁣${key}⁤${encodeURIComponent(JSON.stringify(params))}⁣`;
    const reason = jt("ids.predefinedTypeExpected", { expected: "SOLIDWALL", found: jt("ids.empty") });
    expect(renderStoredText(reason, "en")).toBe("Predefined type SOLIDWALL expected, empty found");
    expect(renderStoredText(`${jt("ids.noApplicable")} ${jt("ids.unsupportedFacets", { facets: "x" })}`, "en")).toBe(
      "No applicable elements; the specification expects at least one. Facets not evaluated: x",
    );
    expect(renderStoredText("Eski metin", "en")).toBe("Eski metin");
    expect(renderStoredText(null, "en")).toBeNull();
  });

  it("clash and parameter change texts: full keys, numbers in the reader's format, count for the plural", () => {
    const jt = (key: string, params: Record<string, string | number> = {}) => `⁣${key}⁤${encodeURIComponent(JSON.stringify(params))}⁣`;
    const limit = jt("clash.geometryTooLarge", { limit: 10_000_000 });
    expect(renderStoredText(limit, "en")).toBe("The geometry of the selected elements is too large (limit of 10,000,000 triangles exceeded). Narrow the selections.");
    expect(renderStoredText(limit, "tr")).toContain("10.000.000");
    const failed = storedText("jobs:clash.failed", { reason: jt("paramChange.notInteger", { value: "1,5", type: "IfcInteger" }) });
    expect(renderStoredText(failed, "en")).toBe('Clash test failed: "1,5" is not an integer (IfcInteger).');
    expect(renderStoredText(storedText("jobs:paramChange.typeChanged", { count: 3 }), "en")).toBe("Changed on the type (3 elements affected).");
  });
});
