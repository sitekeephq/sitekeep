-- OCR of scanned PDFs for search (issue #191 B8, docs/features/DOCUMENT_SEARCH.md#ocr): per PDF version
-- the state of its OCR and the text read per page, so reading the PDF again keeps it.
CREATE TABLE "version_ocr" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reason" text,
	"page_texts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scanned_pages" integer DEFAULT 0 NOT NULL,
	"confidence" real,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "version_ocr" ADD CONSTRAINT "version_ocr_version_id_file_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."file_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "version_ocr" ADD CONSTRAINT "version_ocr_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "version_ocr_project_idx" ON "version_ocr" USING btree ("project_id","status");