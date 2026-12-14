/* @info - The tasks table already exists (0003_review.sql, on staging and prod). A task may now belong to no report (a personal task), and a delete is soft. Additive and idempotent. */
ALTER TABLE "tasks" ALTER COLUMN "report_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;
