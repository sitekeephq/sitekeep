-- Search by naming standard fields (issue #191 B7, docs/features/DOCUMENT_SEARCH.md): the fields read
-- from each file name (Disiplin, Aşama, …) as jsonb with a GIN index for `@>` filters. NULL means
-- "not read yet": the "name_fields_index" job (bulk lane) fills it, also for existing files.
-- Generated with drizzle-kit, then edited: the reset trigger is added by hand.
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "name_fields" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_name_fields_idx" ON "files" USING gin ("name_fields" jsonb_path_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_name_fields_pending_idx" ON "files" USING btree ("project_id") WHERE name_fields IS NULL;--> statement-breakpoint
-- A rename or move that does not write the fields itself clears them, so a stale value never
-- matches; the index job reads the name again.
CREATE OR REPLACE FUNCTION files_name_fields_reset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF (NEW.name IS DISTINCT FROM OLD.name OR NEW.folder_id IS DISTINCT FROM OLD.folder_id)
		AND NEW.name_fields IS NOT DISTINCT FROM OLD.name_fields THEN
		NEW.name_fields := NULL;
	END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS files_name_fields_reset ON "files";--> statement-breakpoint
CREATE TRIGGER files_name_fields_reset BEFORE UPDATE OF name, folder_id ON "files" FOR EACH ROW EXECUTE FUNCTION files_name_fields_reset();
