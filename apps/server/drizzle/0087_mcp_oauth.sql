ALTER TABLE "oauth_clients" ADD COLUMN "dynamic" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD COLUMN "resource" text;--> statement-breakpoint
ALTER TABLE "oauth_refresh_tokens" ADD COLUMN "resource" text;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "oauth_resource" text;