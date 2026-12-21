CREATE TABLE IF NOT EXISTS "period_summaries" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"space_id" integer REFERENCES "spaces"("id"),
	"kind" text NOT NULL CHECK ("kind" IN ('period', 'month')),
	"period_id" integer REFERENCES "reporting_periods"("id"),
	"month_start" date,
	"status" text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'ready', 'failed')),
	"counts" jsonb NOT NULL DEFAULT '{"expected":0,"submitted":0,"late":0,"missing":0}',
	"missing_names" jsonb NOT NULL DEFAULT '[]',
	"blockers" jsonb NOT NULL DEFAULT '[]',
	"body" text,
	"ai_used" boolean NOT NULL DEFAULT false,
	"generated_at" timestamptz,
	"created_at" timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT "period_summaries_kind_chk" CHECK (("kind" = 'period' AND "period_id" IS NOT NULL) OR ("kind" = 'month' AND "month_start" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "period_summaries_one_period" ON "period_summaries" ("workspace_id", COALESCE("space_id", 0), "period_id") WHERE "kind" = 'period';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "period_summaries_one_month" ON "period_summaries" ("workspace_id", COALESCE("space_id", 0), "month_start") WHERE "kind" = 'month';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "period_summaries_list" ON "period_summaries" ("workspace_id", "kind", "created_at" DESC);
