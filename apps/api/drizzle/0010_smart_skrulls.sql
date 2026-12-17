CREATE TABLE "user_focus" (
	"user_id" uuid NOT NULL,
	"track" text NOT NULL,
	"focus" text,
	"version" integer NOT NULL,
	CONSTRAINT "user_focus_user_track_unique" UNIQUE("user_id","track"),
	CONSTRAINT "user_focus_focus_check" CHECK ("user_focus"."focus" in ('flashcards', 'arena')),
	CONSTRAINT "user_focus_version_check" CHECK ("user_focus"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "user_focus" ADD CONSTRAINT "user_focus_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;