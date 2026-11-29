-- Review-scoped markups (issue #207): a markup made inside a review, and when / by whom it was released to the file.
ALTER TABLE "file_markups" ADD COLUMN "review_id" uuid;--> statement-breakpoint
ALTER TABLE "file_markups" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_markups" ADD COLUMN "released_by" uuid;--> statement-breakpoint
ALTER TABLE "file_markups" ADD CONSTRAINT "file_markups_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_markups" ADD CONSTRAINT "file_markups_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_markups_review_idx" ON "file_markups" USING btree ("review_id") WHERE review_id IS NOT NULL;