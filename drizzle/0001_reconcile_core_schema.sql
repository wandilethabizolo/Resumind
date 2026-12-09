-- ============================================================================
-- Migration 0001: Reconcile Core PostgreSQL Schema (37 Tables, FKs, Checks, Indexes)
-- Safe, idempotent migration (non-destructive; no DROP TABLE or data deletion)
-- ============================================================================

-- 1. Create 10 tables missing from 0000_salty_clea.sql
CREATE TABLE IF NOT EXISTS "post_analytics_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "post_id" integer NOT NULL REFERENCES "public"."posts"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
  "event_type" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "comment_reactions" (
  "id" serial PRIMARY KEY NOT NULL,
  "comment_id" integer NOT NULL REFERENCES "public"."comments"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "coach_threads" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
  "title" text DEFAULT 'Career Coaching Session' NOT NULL,
  "focus_area" text DEFAULT 'CV & Positioning' NOT NULL,
  "job_id" integer REFERENCES "public"."jobs"("id") ON DELETE set null,
  "cv_document_id" integer REFERENCES "public"."cv_documents"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "coach_messages" (
  "id" serial PRIMARY KEY NOT NULL,
  "thread_id" integer NOT NULL REFERENCES "public"."coach_threads"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
  "role" text NOT NULL,
  "text" text NOT NULL,
  "action_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "suggested_prompts" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "stored_files" (
  "id" serial PRIMARY KEY NOT NULL,
  "storage_key" text NOT NULL UNIQUE,
  "scope" text DEFAULT 'cv' NOT NULL,
  "mime_type" text DEFAULT 'application/octet-stream' NOT NULL,
  "byte_size" integer DEFAULT 0 NOT NULL,
  "data_base64" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "application_history" (
  "id" serial PRIMARY KEY NOT NULL,
  "application_id" integer NOT NULL REFERENCES "public"."job_applications"("id") ON DELETE cascade,
  "from_stage" text DEFAULT '' NOT NULL,
  "to_stage" text NOT NULL,
  "changed_by_id" integer REFERENCES "public"."users"("id") ON DELETE set null,
  "note" text DEFAULT '' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "interviews" (
  "id" serial PRIMARY KEY NOT NULL,
  "organization_id" integer NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
  "application_id" integer NOT NULL REFERENCES "public"."job_applications"("id") ON DELETE cascade,
  "scheduled_by_id" integer REFERENCES "public"."users"("id") ON DELETE set null,
  "interview_type" text DEFAULT 'video' NOT NULL,
  "scheduled_at" timestamp NOT NULL,
  "location_or_link" text DEFAULT '' NOT NULL,
  "notes" text DEFAULT '' NOT NULL,
  "status" text DEFAULT 'scheduled' NOT NULL,
  "feedback" text DEFAULT '' NOT NULL,
  "outcome" text DEFAULT 'pending' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "talent_pools" (
  "id" serial PRIMARY KEY NOT NULL,
  "organization_id" integer NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
  "name" text NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "created_by_id" integer REFERENCES "public"."users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "talent_pool_members" (
  "id" serial PRIMARY KEY NOT NULL,
  "pool_id" integer NOT NULL REFERENCES "public"."talent_pools"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
  "added_by_id" integer REFERENCES "public"."users"("id") ON DELETE set null,
  "notes" text DEFAULT '' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "trending_keywords" (
  "id" serial PRIMARY KEY NOT NULL,
  "keyword" text NOT NULL,
  "category" text DEFAULT 'search' NOT NULL,
  "count" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

-- 2. Reconcile missing columns on existing tables
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "account_type" text DEFAULT 'professional' NOT NULL;

ALTER TABLE "profiles"
  ADD COLUMN IF NOT EXISTS "contact_email" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "read_receipts_enabled" boolean DEFAULT true NOT NULL;

ALTER TABLE "posts"
  ADD COLUMN IF NOT EXISTS "image_storage_key" text,
  ADD COLUMN IF NOT EXISTS "video_url" text,
  ADD COLUMN IF NOT EXISTS "video_storage_key" text,
  ADD COLUMN IF NOT EXISTS "video_duration_seconds" integer,
  ADD COLUMN IF NOT EXISTS "views_count" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "clicks_count" integer DEFAULT 0 NOT NULL;

ALTER TABLE "jobs"
  ADD COLUMN IF NOT EXISTS "department" text DEFAULT 'General' NOT NULL;

ALTER TABLE "jobs"
  ALTER COLUMN "posted_by_id" DROP NOT NULL;

ALTER TABLE "cv_documents"
  ADD COLUMN IF NOT EXISTS "storage_bucket" text DEFAULT 'cvs' NOT NULL,
  ADD COLUMN IF NOT EXISTS "storage_key" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;

ALTER TABLE "cv_analyses"
  ADD COLUMN IF NOT EXISTS "match_score" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "job_id" integer REFERENCES "public"."jobs"("id") ON DELETE set null;

ALTER TABLE "ai_usage_events"
  ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;

ALTER TABLE "job_applications"
  ADD COLUMN IF NOT EXISTS "cv_title" text,
  ADD COLUMN IF NOT EXISTS "cv_file_name" text,
  ADD COLUMN IF NOT EXISTS "cv_mime_type" text,
  ADD COLUMN IF NOT EXISTS "cv_storage_key" text,
  ADD COLUMN IF NOT EXISTS "cv_extracted_text" text;

-- 3. Reconcile Foreign Keys cleanly (idempotent)
DO $$ BEGIN
  ALTER TABLE "posts"
    ADD CONSTRAINT "posts_repost_of_id_posts_id_fk"
    FOREIGN KEY ("repost_of_id") REFERENCES "public"."posts"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "comments"
    ADD CONSTRAINT "comments_parent_id_comments_id_fk"
    FOREIGN KEY ("parent_id") REFERENCES "public"."comments"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "jobs" DROP CONSTRAINT IF EXISTS "jobs_posted_by_id_users_id_fk";
  ALTER TABLE "jobs"
    ADD CONSTRAINT "jobs_posted_by_id_users_id_fk"
    FOREIGN KEY ("posted_by_id") REFERENCES "public"."users"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "organizations" DROP CONSTRAINT IF EXISTS "organizations_created_by_id_users_id_fk";
  ALTER TABLE "organizations"
    ADD CONSTRAINT "organizations_created_by_id_users_id_fk"
    FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE restrict;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 4. Reconcile CHECK Constraints cleanly (idempotent)
DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_role_check"
    CHECK ("role" IN ('user', 'moderator', 'admin', 'superadmin'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_account_type_check"
    CHECK ("account_type" IN ('professional', 'student', 'recruiter', 'company_admin'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_status_check"
    CHECK ("status" IN ('active', 'suspended'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "profiles" ADD CONSTRAINT "profiles_visibility_check"
    CHECK ("visibility" IN ('public', 'connections', 'private'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "organizations" ADD CONSTRAINT "organizations_verification_status_check"
    CHECK ("verification_status" IN ('pending', 'verified', 'rejected'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "organizations" ADD CONSTRAINT "organizations_status_check"
    CHECK ("status" IN ('active', 'suspended'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "organization_members" ADD CONSTRAINT "org_member_role_check"
    CHECK ("role" IN ('owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer', 'viewer'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "organization_members" ADD CONSTRAINT "org_member_status_check"
    CHECK ("status" IN ('active', 'invited', 'suspended', 'removed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "posts" ADD CONSTRAINT "posts_post_type_check"
    CHECK ("post_type" IN ('update', 'achievement', 'article', 'repost'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "posts" ADD CONSTRAINT "posts_visibility_check"
    CHECK ("visibility" IN ('public', 'connections'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "posts" ADD CONSTRAINT "posts_moderation_check"
    CHECK ("moderation_status" IN ('approved', 'flagged', 'removed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "post_reactions" ADD CONSTRAINT "post_reactions_type_check"
    CHECK ("type" IN ('like', 'love', 'celebrate', 'support', 'insightful', 'funny', 'dislike', 'hate'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "post_analytics_events" ADD CONSTRAINT "post_analytics_event_type_check"
    CHECK ("event_type" IN ('view', 'click'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "comments" ADD CONSTRAINT "comments_moderation_check"
    CHECK ("moderation_status" IN ('approved', 'flagged', 'removed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "connections" ADD CONSTRAINT "connections_no_self_check"
    CHECK ("requester_id" <> "recipient_id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "connections" ADD CONSTRAINT "connections_status_check"
    CHECK ("status" IN ('pending', 'accepted', 'rejected'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "follows" ADD CONSTRAINT "follows_no_self_check"
    CHECK ("follower_id" <> "following_id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "blocks" ADD CONSTRAINT "blocks_no_self_check"
    CHECK ("blocker_id" <> "blocked_id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "trending_keywords" ADD CONSTRAINT "trending_keywords_count_check"
    CHECK ("count" >= 1);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "jobs" ADD CONSTRAINT "jobs_work_arrangement_check"
    CHECK ("work_arrangement" IN ('remote', 'hybrid', 'onsite'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "jobs" ADD CONSTRAINT "jobs_employment_type_check"
    CHECK ("employment_type" IN ('full-time', 'part-time', 'contract', 'internship'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "jobs" ADD CONSTRAINT "jobs_experience_level_check"
    CHECK ("experience_level" IN ('entry', 'mid', 'senior', 'executive'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "jobs" ADD CONSTRAINT "jobs_status_check"
    CHECK ("status" IN ('draft', 'published', 'paused', 'closed', 'archived', 'moderated'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "cv_analyses" ADD CONSTRAINT "cv_analyses_score_check"
    CHECK ("match_score" >= 0 AND "match_score" <= 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "coach_messages" ADD CONSTRAINT "coach_messages_role_check"
    CHECK ("role" IN ('user', 'assistant'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ai_interview_sessions" ADD CONSTRAINT "ai_interview_status_check"
    CHECK ("status" IN ('active', 'completed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_stage_check"
    CHECK ("stage" IN ('submitted', 'screening', 'shortlisted', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "interviews" ADD CONSTRAINT "interviews_type_check"
    CHECK ("interview_type" IN ('video', 'in_person', 'phone'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "interviews" ADD CONSTRAINT "interviews_status_check"
    CHECK ("status" IN ('scheduled', 'completed', 'cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "interviews" ADD CONSTRAINT "interviews_outcome_check"
    CHECK ("outcome" IN ('pending', 'pass', 'hold', 'reject'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "reports" ADD CONSTRAINT "reports_target_type_check"
    CHECK ("target_type" IN ('post', 'comment', 'user', 'job', 'organization', 'message'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "reports" ADD CONSTRAINT "reports_status_check"
    CHECK ("status" IN ('open', 'resolved', 'dismissed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 5. Indexes and uniqueness
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_lower_idx" ON "users" USING btree (lower("email"));
CREATE INDEX IF NOT EXISTS "orgs_created_by_idx" ON "organizations" USING btree ("created_by_id");
CREATE INDEX IF NOT EXISTS "posts_org_idx" ON "posts" USING btree ("organization_id");
CREATE INDEX IF NOT EXISTS "posts_topic_idx" ON "posts" USING btree ("topic");
CREATE INDEX IF NOT EXISTS "post_reactions_user_idx" ON "post_reactions" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "saved_posts_user_idx" ON "saved_posts" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "post_analytics_post_idx" ON "post_analytics_events" USING btree ("post_id");
CREATE INDEX IF NOT EXISTS "post_analytics_user_post_idx" ON "post_analytics_events" USING btree ("post_id", "user_id", "event_type");
CREATE INDEX IF NOT EXISTS "comments_author_idx" ON "comments" USING btree ("author_id");
CREATE UNIQUE INDEX IF NOT EXISTS "comment_reaction_unique_idx" ON "comment_reactions" USING btree ("comment_id", "user_id");
CREATE INDEX IF NOT EXISTS "follows_following_idx" ON "follows" USING btree ("following_id");
CREATE INDEX IF NOT EXISTS "blocks_blocked_idx" ON "blocks" USING btree ("blocked_id");
CREATE UNIQUE INDEX IF NOT EXISTS "trending_keyword_cat_unique_idx" ON "trending_keywords" USING btree (lower("keyword"), "category");
CREATE INDEX IF NOT EXISTS "trending_keywords_count_idx" ON "trending_keywords" USING btree ("category", "count");
CREATE INDEX IF NOT EXISTS "jobs_status_created_idx" ON "jobs" USING btree ("status", "created_at");
CREATE INDEX IF NOT EXISTS "saved_jobs_user_idx" ON "saved_jobs" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "coach_threads_user_idx" ON "coach_threads" USING btree ("user_id", "updated_at");
CREATE INDEX IF NOT EXISTS "coach_messages_thread_idx" ON "coach_messages" USING btree ("thread_id", "created_at");
CREATE INDEX IF NOT EXISTS "stored_files_scope_idx" ON "stored_files" USING btree ("scope");
CREATE INDEX IF NOT EXISTS "job_applications_job_stage_idx" ON "job_applications" USING btree ("job_id", "stage");
CREATE INDEX IF NOT EXISTS "app_history_app_idx" ON "application_history" USING btree ("application_id");
CREATE INDEX IF NOT EXISTS "interviews_org_idx" ON "interviews" USING btree ("organization_id");
CREATE INDEX IF NOT EXISTS "interviews_app_idx" ON "interviews" USING btree ("application_id");
CREATE INDEX IF NOT EXISTS "talent_pools_org_idx" ON "talent_pools" USING btree ("organization_id");
CREATE UNIQUE INDEX IF NOT EXISTS "talent_pool_member_unique_idx" ON "talent_pool_members" USING btree ("pool_id", "user_id");
CREATE INDEX IF NOT EXISTS "talent_pool_members_user_idx" ON "talent_pool_members" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "notifications_user_created_idx" ON "notifications" USING btree ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "audit_actor_idx" ON "audit_events" USING btree ("actor_id");
