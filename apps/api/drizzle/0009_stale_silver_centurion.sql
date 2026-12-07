CREATE TABLE "interview_digest_identity" (
	"id" integer PRIMARY KEY NOT NULL,
	"fingerprint" text,
	CONSTRAINT "interview_digest_identity_singleton" CHECK ("interview_digest_identity"."id" = 1)
);
--> statement-breakpoint
INSERT INTO "interview_digest_identity" ("id", "fingerprint") VALUES (1, NULL);
