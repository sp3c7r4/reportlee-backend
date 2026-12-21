CREATE TABLE IF NOT EXISTS "attendance_records" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"membership_id" integer NOT NULL REFERENCES "memberships"("id"),
	"space_id" integer NOT NULL REFERENCES "spaces"("id"),
	"check_in_at" timestamptz NOT NULL DEFAULT now(),
	"check_in_photo_key" text NOT NULL,
	"check_in_lat" double precision,
	"check_in_lng" double precision,
	"check_in_accuracy" double precision,
	"check_out_at" timestamptz,
	"check_out_photo_key" text,
	"check_out_lat" double precision,
	"check_out_lng" double precision,
	"check_out_accuracy" double precision,
	"flags" text[] NOT NULL DEFAULT '{}',
	"created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_one_open" ON "attendance_records" ("membership_id") WHERE "check_out_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_space_day" ON "attendance_records" ("workspace_id", "space_id", "check_in_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_member_day" ON "attendance_records" ("membership_id", "check_in_at" DESC);
