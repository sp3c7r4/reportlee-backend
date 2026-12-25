CREATE TABLE IF NOT EXISTS "attendance_corrections" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"record_id" integer NOT NULL REFERENCES "attendance_records"("id"),
	"actor_membership_id" integer NOT NULL REFERENCES "memberships"("id"),
	"reason" text NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_corrections_record" ON "attendance_corrections" ("record_id", "id");
