/** In-browser viewers: preview derivatives per version (office PDF, sheet JSON, DXF) and extracted text. */
import { sql } from "drizzle-orm";
import { boolean, customType, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { PdfOcrStatus, PreviewMeta, PreviewStatus, StoredPreviewKind } from "@sitekeep/shared";
import { fileVersions, projects } from "./schema.js";

/**
 * One row per version and preview kind. Kept apart from file_versions.derivative_* (the IFC →
 * Fragments derivative) so both can exist and evolve separately.
 */
export const versionPreviews = pgTable(
  "version_previews",
  {
    versionId: uuid("version_id")
      .notNull()
      .references(() => fileVersions.id, { onDelete: "cascade" }),
    kind: text("kind").$type<StoredPreviewKind>().notNull(),
    status: text("status").$type<PreviewStatus>().notNull().default("pending"),
    /** Stored derivative (null for text-only previews and DXF originals). */
    storageKey: text("storage_key"),
    error: text("error"),
    meta: jsonb("meta").$type<PreviewMeta>().notNull().default({}),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.kind] })],
);

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/** Plain text of a version for search and the "Sor" assistant (office, sheets, drawings, PDF, text). */
export const versionTexts = pgTable(
  "version_texts",
  {
    versionId: uuid("version_id")
      .primaryKey()
      .references(() => fileVersions.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Where the text came from: "office", "sheet", "cad", "pdf", "text". */
    source: text("source").notNull(),
    content: text("content").notNull(),
    truncated: boolean("truncated").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Full-text vector of the folded text (simple configuration: no stemming, Turkish I folded like
     * foldTr) with / - _ . , ; : read as spaces, so codes such as C30/37 or DOC-01-A index their parts.
     * Search finds words by it (GIN) and ranks with it. Kept by the database; the first 100 000 characters.
     */
    tsv: tsvector("tsv").generatedAlwaysAs(
      sql`to_tsvector('simple'::regconfig, lower(translate(left(content, 100000), 'İIıŞĞÜÖÇ/-_.,;:', 'iiişğüöç       ')))`, // i18n-ok: Turkish case folding
    ),
  },
  (t) => [index("version_texts_project_idx").on(t.projectId), index("version_texts_tsv_idx").using("gin", t.tsv)],
);

/**
 * OCR of a scanned PDF version for search (#191 B8, docs/features/DOCUMENT_SEARCH.md#ocr): the
 * text Tesseract read from the pages without a text layer, kept per page so that reading the PDF's
 * text again (version_texts) puts it back without running OCR again. One row per version.
 */
export const versionOcr = pgTable(
  "version_ocr",
  {
    versionId: uuid("version_id")
      .primaryKey()
      .references(() => fileVersions.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** queued | done | partial (page or time limit) | skipped (too large, OCR off, unreadable) | failed. */
    status: text("status").$type<PdfOcrStatus>().notNull().default("queued"),
    /** Why partial / skipped / failed: "too_large", "page_limit", "time_limit", "disabled", "unreadable", or the error. */
    reason: text("reason"),
    /** Page number (1-based) → text read by OCR. */
    pageTexts: jsonb("page_texts").$type<Record<string, string>>().notNull().default({}),
    /** Pages without a text layer found in the PDF (read or not). */
    scannedPages: integer("scanned_pages").notNull().default(0),
    /** Mean word confidence of the pages read, 0..1. */
    confidence: real("confidence"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("version_ocr_project_idx").on(t.projectId, t.status)],
);
