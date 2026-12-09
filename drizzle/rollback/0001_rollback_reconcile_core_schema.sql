-- Rollback 0001: Safe non-destructive rollback of added constraints/indexes only.
-- NOTE: Existing tables and user data columns (including CV snapshots) are intentionally preserved.

DROP INDEX IF EXISTS "users_email_lower_idx";
DROP INDEX IF EXISTS "trending_keyword_cat_unique_idx";
DROP INDEX IF EXISTS "trending_keywords_count_idx";
DROP INDEX IF EXISTS "jobs_status_created_idx";
DROP INDEX IF EXISTS "job_applications_job_stage_idx";
DROP INDEX IF EXISTS "notifications_user_created_idx";
DROP INDEX IF EXISTS "audit_actor_idx";

ALTER TABLE "posts" DROP CONSTRAINT IF EXISTS "posts_repost_of_id_posts_id_fk";
ALTER TABLE "comments" DROP CONSTRAINT IF EXISTS "comments_parent_id_comments_id_fk";
ALTER TABLE "job_applications" DROP CONSTRAINT IF EXISTS "job_applications_stage_check";
ALTER TABLE "organization_members" DROP CONSTRAINT IF EXISTS "org_member_role_check";
ALTER TABLE "organization_members" DROP CONSTRAINT IF EXISTS "org_member_status_check";
