/* @info - Staging already ran main's 0003_review.sql, which created report_comments without deleted_at; 0003_report_comments then skips its CREATE. Additive and idempotent. */
ALTER TABLE "report_comments" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;
