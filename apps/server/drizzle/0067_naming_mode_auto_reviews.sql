-- #213: folder naming mode (inherit | none | standard) and automatic review start rules.
CREATE TABLE "auto_review_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"file_version_id" uuid NOT NULL,
	"event" text NOT NULL,
	"actor_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"job_id" uuid,
	"review_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "auto_review_rule_folders" (
	"rule_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	CONSTRAINT "auto_review_rule_folders_rule_id_folder_id_pk" PRIMARY KEY("rule_id","folder_id")
);
--> statement-breakpoint
CREATE TABLE "auto_review_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"include_subfolders" boolean DEFAULT false NOT NULL,
	"events" jsonb NOT NULL,
	"template_id" uuid NOT NULL,
	"title_pattern" text,
	"initiator" text DEFAULT 'uploader' NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "folders" ADD COLUMN "naming_mode" text DEFAULT 'inherit' NOT NULL;--> statement-breakpoint
-- #213: existing folders keep their behaviour: a folder that sets a standard itself is "standard", the rest inherit.
UPDATE "folders" SET "naming_mode" = 'standard' WHERE "naming_standard_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "auto_review_items" ADD CONSTRAINT "auto_review_items_rule_id_auto_review_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."auto_review_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_items" ADD CONSTRAINT "auto_review_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_items" ADD CONSTRAINT "auto_review_items_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_items" ADD CONSTRAINT "auto_review_items_file_version_id_file_versions_id_fk" FOREIGN KEY ("file_version_id") REFERENCES "public"."file_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_items" ADD CONSTRAINT "auto_review_items_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_items" ADD CONSTRAINT "auto_review_items_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_rule_folders" ADD CONSTRAINT "auto_review_rule_folders_rule_id_auto_review_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."auto_review_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_rule_folders" ADD CONSTRAINT "auto_review_rule_folders_folder_id_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_rules" ADD CONSTRAINT "auto_review_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_rules" ADD CONSTRAINT "auto_review_rules_template_id_workflow_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."workflow_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_review_rules" ADD CONSTRAINT "auto_review_rules_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "auto_review_items_rule_version" ON "auto_review_items" USING btree ("rule_id","file_version_id");--> statement-breakpoint
CREATE INDEX "auto_review_items_rule_status_idx" ON "auto_review_items" USING btree ("rule_id","status");--> statement-breakpoint
CREATE INDEX "auto_review_rule_folders_folder_idx" ON "auto_review_rule_folders" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX "auto_review_rules_project_idx" ON "auto_review_rules" USING btree ("project_id");