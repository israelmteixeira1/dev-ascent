ALTER TABLE "interviews" ADD COLUMN "creation_key" text;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "creation_duration_seconds" integer;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_user_creation_key_unique" UNIQUE("user_id","creation_key");