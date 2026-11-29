CREATE TABLE "photo_tags" (
	"project_id" uuid NOT NULL,
	"photo_key" text NOT NULL,
	"tag" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_tags_project_id_photo_key_tag_pk" PRIMARY KEY("project_id","photo_key","tag")
);
--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "photo_tags_project_tag_idx" ON "photo_tags" USING btree ("project_id","tag");