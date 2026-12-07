CREATE TABLE "interview_receipts" (
	"interview_id" uuid NOT NULL,
	"key" text NOT NULL,
	"digest" text NOT NULL,
	CONSTRAINT "interview_receipts_key_unique" UNIQUE("interview_id","key")
);
--> statement-breakpoint
ALTER TABLE "interview_receipts" ADD CONSTRAINT "interview_receipts_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;