-- Model sets bound to folders (#207 P2): models in these folders (and subfolders) belong to the set, latest version.
ALTER TABLE "model_sets" ADD COLUMN IF NOT EXISTS "folder_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
