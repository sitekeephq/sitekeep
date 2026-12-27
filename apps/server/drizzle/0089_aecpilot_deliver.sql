ALTER TABLE "oauth_clients" ADD COLUMN "builtin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "opencde_doc_session_files" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
ALTER TABLE "opencde_doc_session_files" ADD COLUMN "attributes" jsonb;--> statement-breakpoint
ALTER TABLE "opencde_doc_session_files" ADD COLUMN "comment" text;--> statement-breakpoint
ALTER TABLE "opencde_doc_sessions" ADD COLUMN "headless" boolean DEFAULT false NOT NULL;--> statement-breakpoint
INSERT INTO "oauth_clients" ("client_id", "name", "description", "type", "redirect_uris", "scopes", "builtin")
VALUES (
  'sitekeep-aecpilot',
  'AEC Pilot',
  'Autodesk eklentileri (Revit, Civil 3D …): CDE''ye Gönder ve CDE''den Seç (OpenCDE Documents API).',
  'public',
  ARRAY['http://127.0.0.1/aecpilot/opencde/oauth', 'http://localhost/aecpilot/opencde/oauth', 'http://[::1]/aecpilot/opencde/oauth']::text[],
  ARRAY['documents', 'read']::text[],
  true
)
ON CONFLICT ("client_id") DO UPDATE SET "builtin" = true;
