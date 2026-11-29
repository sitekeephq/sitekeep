CREATE TABLE "project_security_classes" (
	"project_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"rank" integer NOT NULL,
	"hide_from_others" boolean DEFAULT false NOT NULL,
	"restrict_download" boolean DEFAULT false NOT NULL,
	"restrict_share" boolean DEFAULT false NOT NULL,
	"restrict_outbound" boolean DEFAULT false NOT NULL,
	"watermark" boolean DEFAULT false NOT NULL,
	"log_access" boolean DEFAULT false NOT NULL,
	"allowed_role_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_security_classes_project_id_code_pk" PRIMARY KEY("project_id","code")
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "security_class" text;--> statement-breakpoint
ALTER TABLE "folders" ADD COLUMN "security_class" text;--> statement-breakpoint
ALTER TABLE "project_security_classes" ADD CONSTRAINT "project_security_classes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_security_classes" ADD CONSTRAINT "project_security_classes_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_security_classes_rank" ON "project_security_classes" USING btree ("project_id","rank");