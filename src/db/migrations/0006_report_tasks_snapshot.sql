/* @info - The author's tasks, frozen when the report is submitted (report-includes-tasks D1). Nullable: older reports have none. Additive and idempotent. */
ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "tasks_snapshot" jsonb;
