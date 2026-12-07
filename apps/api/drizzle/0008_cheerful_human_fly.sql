CREATE TABLE "interview_creation_tombstones" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	CONSTRAINT "interview_creation_tombstones_user_key_unique" UNIQUE("user_id","key")
);
--> statement-breakpoint
ALTER TABLE "interview_creation_tombstones" ADD CONSTRAINT "interview_creation_tombstones_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;