CREATE TABLE "sheet_merges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"pages" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"storage_key" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "drawing_sheet_settings" ADD COLUMN "confirm_after_reading" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drawing_sheets" ADD COLUMN "short_number" text;--> statement-breakpoint
ALTER TABLE "drawing_sheets" ADD COLUMN "pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sheet_merges" ADD CONSTRAINT "sheet_merges_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheet_merges" ADD CONSTRAINT "sheet_merges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sheet_merges_user_idx" ON "sheet_merges" USING btree ("project_id","user_id","created_at");