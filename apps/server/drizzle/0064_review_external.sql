-- Reviews brought from another system (Connect: ACC Reviews, issue #208): steps, people, files and numbers there.
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "external" jsonb;
