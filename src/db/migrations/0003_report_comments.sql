CREATE TABLE IF NOT EXISTS "report_comments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"report_id" integer NOT NULL,
	"author_membership_id" integer NOT NULL,
	"body" varchar(2000) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"deleted_at" timestamp
);
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_comments" ADD CONSTRAINT "report_comments_report_fk" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_comments" ADD CONSTRAINT "report_comments_author_fk" FOREIGN KEY ("author_membership_id") REFERENCES "memberships"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_comments" ADD CONSTRAINT "report_comments_body_chk" CHECK (length(btrim("body")) > 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_comments_report_created_idx" ON "report_comments" ("report_id", "created_at");
