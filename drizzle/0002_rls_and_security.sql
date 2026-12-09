-- ============================================================================
-- Migration 0002: Row Level Security (RLS) & Helper Functions for All 37 Tables
-- Restrictive default access (deny-by-default for anon/authenticated unless matched)
-- Note: Express server using service_role / direct postgres owner retains full access.
-- ============================================================================

-- 1. Security Helper Functions (SECURITY DEFINER, safe search_path)
CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id
  FROM public.users u
  WHERE u.status = 'active'
    AND (
      u.uid = auth.uid()::text
      OR (
        coalesce(auth.jwt()->>'email', '') <> ''
        AND lower(u.email) = lower(auth.jwt()->>'email')
      )
    )
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_app_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(
    (
      SELECT u.role
      FROM public.users u
      WHERE u.id = public.current_app_user_id()
      LIMIT 1
    ),
    'user'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_platform_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_app_role() IN ('moderator', 'admin', 'superadmin');
$$;

CREATE OR REPLACE FUNCTION public.is_org_member(p_org_id integer, p_roles text[] DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members m
    WHERE m.organization_id = p_org_id
      AND m.user_id = public.current_app_user_id()
      AND m.status = 'active'
      AND (p_roles IS NULL OR m.role = ANY(p_roles))
  );
$$;

CREATE OR REPLACE FUNCTION public.is_blocked_between(p_user_a integer, p_user_b integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.blocks b
    WHERE (b.blocker_id = p_user_a AND b.blocked_id = p_user_b)
       OR (b.blocker_id = p_user_b AND b.blocked_id = p_user_a)
  );
$$;

CREATE OR REPLACE FUNCTION public.are_connected(p_user_a integer, p_user_b integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.connections c
    WHERE c.status = 'accepted'
      AND (
        (c.requester_id = p_user_a AND c.recipient_id = p_user_b)
        OR (c.requester_id = p_user_b AND c.recipient_id = p_user_a)
      )
  );
$$;

-- 2. Enable RLS across all 37 tables
ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organization_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."posts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."post_reactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."saved_posts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."post_analytics_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."comments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."comment_reactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."follows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."blocks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trending_keywords" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."saved_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cv_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cv_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cv_analyses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ai_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."coach_threads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."coach_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."stored_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ai_interview_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ai_usage_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."job_applications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."application_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."interviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."talent_pools" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."talent_pool_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."conversation_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."audit_events" ENABLE ROW LEVEL SECURITY;

-- 3. Drop and re-create policies idempotently

-- USERS
DROP POLICY IF EXISTS users_select_authenticated ON public.users;
CREATE POLICY users_select_authenticated ON public.users
  FOR SELECT TO authenticated
  USING (
    id = public.current_app_user_id()
    OR public.is_platform_staff()
    OR status = 'active'
  );

DROP POLICY IF EXISTS users_update_self ON public.users;
CREATE POLICY users_update_self ON public.users
  FOR UPDATE TO authenticated
  USING (id = public.current_app_user_id())
  WITH CHECK (id = public.current_app_user_id());

-- SESSIONS
DROP POLICY IF EXISTS sessions_owner_all ON public.sessions;
CREATE POLICY sessions_owner_all ON public.sessions
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- PROFILES
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_app_user_id()
    OR public.is_platform_staff()
    OR (
      NOT public.is_blocked_between(public.current_app_user_id(), user_id)
      AND (
        visibility = 'public'
        OR (visibility = 'connections' AND public.are_connected(public.current_app_user_id(), user_id))
      )
    )
  );

DROP POLICY IF EXISTS profiles_owner_modify ON public.profiles;
CREATE POLICY profiles_owner_modify ON public.profiles
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- ORGANIZATIONS
DROP POLICY IF EXISTS organizations_select_policy ON public.organizations;
CREATE POLICY organizations_select_policy ON public.organizations
  FOR SELECT TO authenticated
  USING (
    status = 'active'
    OR public.is_org_member(id)
    OR public.is_platform_staff()
  );

DROP POLICY IF EXISTS organizations_insert_policy ON public.organizations;
CREATE POLICY organizations_insert_policy ON public.organizations
  FOR INSERT TO authenticated
  WITH CHECK (created_by_id = public.current_app_user_id());

DROP POLICY IF EXISTS organizations_update_policy ON public.organizations;
CREATE POLICY organizations_update_policy ON public.organizations
  FOR UPDATE TO authenticated
  USING (public.is_org_member(id, ARRAY['owner', 'admin']) OR public.is_platform_staff());

-- ORGANIZATION MEMBERS
DROP POLICY IF EXISTS org_members_select_policy ON public.organization_members;
CREATE POLICY org_members_select_policy ON public.organization_members
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_app_user_id()
    OR public.is_org_member(organization_id)
    OR public.is_platform_staff()
  );

DROP POLICY IF EXISTS org_members_manage_policy ON public.organization_members;
CREATE POLICY org_members_manage_policy ON public.organization_members
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id, ARRAY['owner', 'admin']) OR public.is_platform_staff())
  WITH CHECK (public.is_org_member(organization_id, ARRAY['owner', 'admin']) OR public.is_platform_staff());

-- POSTS
DROP POLICY IF EXISTS posts_select_policy ON public.posts;
CREATE POLICY posts_select_policy ON public.posts
  FOR SELECT TO authenticated
  USING (
    author_id = public.current_app_user_id()
    OR public.is_platform_staff()
    OR (
      moderation_status <> 'removed'
      AND NOT public.is_blocked_between(public.current_app_user_id(), author_id)
      AND (
        visibility = 'public'
        OR (visibility = 'connections' AND public.are_connected(public.current_app_user_id(), author_id))
      )
    )
  );

DROP POLICY IF EXISTS posts_owner_modify ON public.posts;
CREATE POLICY posts_owner_modify ON public.posts
  FOR ALL TO authenticated
  USING (author_id = public.current_app_user_id() OR public.is_platform_staff())
  WITH CHECK (author_id = public.current_app_user_id() OR public.is_platform_staff());

-- POST REACTIONS, SAVED POSTS, POST ANALYTICS
DROP POLICY IF EXISTS post_reactions_select ON public.post_reactions;
CREATE POLICY post_reactions_select ON public.post_reactions FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS post_reactions_owner ON public.post_reactions;
CREATE POLICY post_reactions_owner ON public.post_reactions
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS saved_posts_owner ON public.saved_posts;
CREATE POLICY saved_posts_owner ON public.saved_posts
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS post_analytics_owner_or_author ON public.post_analytics_events;
CREATE POLICY post_analytics_owner_or_author ON public.post_analytics_events
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_app_user_id()
    OR EXISTS (SELECT 1 FROM public.posts p WHERE p.id = post_id AND p.author_id = public.current_app_user_id())
  );
DROP POLICY IF EXISTS post_analytics_insert ON public.post_analytics_events;
CREATE POLICY post_analytics_insert ON public.post_analytics_events
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_app_user_id());

-- COMMENTS & COMMENT REACTIONS
DROP POLICY IF EXISTS comments_select ON public.comments;
CREATE POLICY comments_select ON public.comments
  FOR SELECT TO authenticated
  USING (
    moderation_status <> 'removed'
    OR author_id = public.current_app_user_id()
    OR public.is_platform_staff()
  );
DROP POLICY IF EXISTS comments_owner ON public.comments;
CREATE POLICY comments_owner ON public.comments
  FOR ALL TO authenticated
  USING (author_id = public.current_app_user_id() OR public.is_platform_staff())
  WITH CHECK (author_id = public.current_app_user_id() OR public.is_platform_staff());

DROP POLICY IF EXISTS comment_reactions_select ON public.comment_reactions;
CREATE POLICY comment_reactions_select ON public.comment_reactions FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS comment_reactions_owner ON public.comment_reactions;
CREATE POLICY comment_reactions_owner ON public.comment_reactions
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- NETWORKING (CONNECTIONS, FOLLOWS, BLOCKS, TRENDING KEYWORDS)
DROP POLICY IF EXISTS connections_participant ON public.connections;
CREATE POLICY connections_participant ON public.connections
  FOR ALL TO authenticated
  USING (requester_id = public.current_app_user_id() OR recipient_id = public.current_app_user_id())
  WITH CHECK (requester_id = public.current_app_user_id() OR recipient_id = public.current_app_user_id());

DROP POLICY IF EXISTS follows_select ON public.follows;
CREATE POLICY follows_select ON public.follows FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS follows_owner ON public.follows;
CREATE POLICY follows_owner ON public.follows
  FOR ALL TO authenticated
  USING (follower_id = public.current_app_user_id())
  WITH CHECK (follower_id = public.current_app_user_id());

DROP POLICY IF EXISTS blocks_owner ON public.blocks;
CREATE POLICY blocks_owner ON public.blocks
  FOR ALL TO authenticated
  USING (blocker_id = public.current_app_user_id())
  WITH CHECK (blocker_id = public.current_app_user_id());

DROP POLICY IF EXISTS trending_keywords_select ON public.trending_keywords;
CREATE POLICY trending_keywords_select ON public.trending_keywords FOR SELECT TO authenticated USING (true);

-- JOBS & SAVED JOBS
DROP POLICY IF EXISTS jobs_select_policy ON public.jobs;
CREATE POLICY jobs_select_policy ON public.jobs
  FOR SELECT TO authenticated
  USING (
    status = 'published'
    OR public.is_org_member(organization_id)
    OR public.is_platform_staff()
  );

DROP POLICY IF EXISTS jobs_manage_policy ON public.jobs;
CREATE POLICY jobs_manage_policy ON public.jobs
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id, ARRAY['owner', 'admin', 'recruiter']) OR public.is_platform_staff())
  WITH CHECK (public.is_org_member(organization_id, ARRAY['owner', 'admin', 'recruiter']) OR public.is_platform_staff());

DROP POLICY IF EXISTS saved_jobs_owner ON public.saved_jobs;
CREATE POLICY saved_jobs_owner ON public.saved_jobs
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- CANDIDATE PRIVATE CAREER TABLES (CVs, VERSIONS, ANALYSES, AI DOCS, COACH, INTERVIEWS, AI USAGE)
DROP POLICY IF EXISTS cv_documents_access ON public.cv_documents;
CREATE POLICY cv_documents_access ON public.cv_documents
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_app_user_id()
    OR EXISTS (
      SELECT 1
      FROM public.job_applications a
      JOIN public.jobs j ON j.id = a.job_id
      WHERE a.cv_document_id = cv_documents.id
        AND public.is_org_member(j.organization_id)
    )
  );
DROP POLICY IF EXISTS cv_documents_owner_modify ON public.cv_documents;
CREATE POLICY cv_documents_owner_modify ON public.cv_documents
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS cv_versions_owner ON public.cv_versions;
CREATE POLICY cv_versions_owner ON public.cv_versions
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS cv_analyses_owner ON public.cv_analyses;
CREATE POLICY cv_analyses_owner ON public.cv_analyses
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS ai_documents_owner ON public.ai_documents;
CREATE POLICY ai_documents_owner ON public.ai_documents
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS coach_threads_owner ON public.coach_threads;
CREATE POLICY coach_threads_owner ON public.coach_threads
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS coach_messages_owner ON public.coach_messages;
CREATE POLICY coach_messages_owner ON public.coach_messages
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS ai_interview_sessions_owner ON public.ai_interview_sessions;
CREATE POLICY ai_interview_sessions_owner ON public.ai_interview_sessions
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS ai_usage_events_owner ON public.ai_usage_events;
CREATE POLICY ai_usage_events_owner ON public.ai_usage_events
  FOR SELECT TO authenticated
  USING (user_id = public.current_app_user_id() OR public.is_platform_staff());

-- STORED FILES: Server-only fallback table (no public/authenticated direct table access)
DROP POLICY IF EXISTS stored_files_deny_all ON public.stored_files;
CREATE POLICY stored_files_deny_all ON public.stored_files
  FOR ALL TO authenticated, anon
  USING (false)
  WITH CHECK (false);

-- JOB APPLICATIONS, HISTORY, INTERVIEWS, TALENT POOLS
DROP POLICY IF EXISTS job_applications_select ON public.job_applications;
CREATE POLICY job_applications_select ON public.job_applications
  FOR SELECT TO authenticated
  USING (
    applicant_id = public.current_app_user_id()
    OR EXISTS (
      SELECT 1 FROM public.jobs j
      WHERE j.id = job_id AND public.is_org_member(j.organization_id)
    )
  );

DROP POLICY IF EXISTS job_applications_insert ON public.job_applications;
CREATE POLICY job_applications_insert ON public.job_applications
  FOR INSERT TO authenticated
  WITH CHECK (applicant_id = public.current_app_user_id());

DROP POLICY IF EXISTS job_applications_update ON public.job_applications;
CREATE POLICY job_applications_update ON public.job_applications
  FOR UPDATE TO authenticated
  USING (
    applicant_id = public.current_app_user_id()
    OR EXISTS (
      SELECT 1 FROM public.jobs j
      WHERE j.id = job_id
        AND public.is_org_member(j.organization_id, ARRAY['owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer'])
    )
  );

DROP POLICY IF EXISTS app_history_select ON public.application_history;
CREATE POLICY app_history_select ON public.application_history
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.job_applications a
      JOIN public.jobs j ON j.id = a.job_id
      WHERE a.id = application_id
        AND (a.applicant_id = public.current_app_user_id() OR public.is_org_member(j.organization_id))
    )
  );

DROP POLICY IF EXISTS interviews_select ON public.interviews;
CREATE POLICY interviews_select ON public.interviews
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    OR EXISTS (
      SELECT 1 FROM public.job_applications a
      WHERE a.id = application_id AND a.applicant_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS interviews_manage ON public.interviews;
CREATE POLICY interviews_manage ON public.interviews
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id, ARRAY['owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer']))
  WITH CHECK (public.is_org_member(organization_id, ARRAY['owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer']));

DROP POLICY IF EXISTS talent_pools_select ON public.talent_pools;
CREATE POLICY talent_pools_select ON public.talent_pools
  FOR SELECT TO authenticated
  USING (public.is_org_member(organization_id));

DROP POLICY IF EXISTS talent_pools_manage ON public.talent_pools;
CREATE POLICY talent_pools_manage ON public.talent_pools
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id, ARRAY['owner', 'admin', 'recruiter']))
  WITH CHECK (public.is_org_member(organization_id, ARRAY['owner', 'admin', 'recruiter']));

DROP POLICY IF EXISTS talent_pool_members_select ON public.talent_pool_members;
CREATE POLICY talent_pool_members_select ON public.talent_pool_members
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.talent_pools p
      WHERE p.id = pool_id AND public.is_org_member(p.organization_id)
    )
  );

DROP POLICY IF EXISTS talent_pool_members_manage ON public.talent_pool_members;
CREATE POLICY talent_pool_members_manage ON public.talent_pool_members
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.talent_pools p
      WHERE p.id = pool_id AND public.is_org_member(p.organization_id, ARRAY['owner', 'admin', 'recruiter'])
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.talent_pools p
      WHERE p.id = pool_id AND public.is_org_member(p.organization_id, ARRAY['owner', 'admin', 'recruiter'])
    )
  );

-- MESSAGING & NOTIFICATIONS
DROP POLICY IF EXISTS conversations_select ON public.conversations;
CREATE POLICY conversations_select ON public.conversations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversation_members m
      WHERE m.conversation_id = id AND m.user_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS conversation_members_policy ON public.conversation_members;
CREATE POLICY conversation_members_policy ON public.conversation_members
  FOR ALL TO authenticated
  USING (
    user_id = public.current_app_user_id()
    OR EXISTS (
      SELECT 1 FROM public.conversation_members m2
      WHERE m2.conversation_id = conversation_id AND m2.user_id = public.current_app_user_id()
    )
  )
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS messages_select ON public.messages;
CREATE POLICY messages_select ON public.messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversation_members m
      WHERE m.conversation_id = conversation_id AND m.user_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS messages_insert ON public.messages;
CREATE POLICY messages_insert ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_id = public.current_app_user_id()
    AND EXISTS (
      SELECT 1 FROM public.conversation_members m
      WHERE m.conversation_id = conversation_id AND m.user_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS messages_delete ON public.messages;
CREATE POLICY messages_delete ON public.messages
  FOR DELETE TO authenticated
  USING (sender_id = public.current_app_user_id());

DROP POLICY IF EXISTS notifications_owner ON public.notifications;
CREATE POLICY notifications_owner ON public.notifications
  FOR ALL TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- REPORTS & AUDIT LOGS
DROP POLICY IF EXISTS reports_select ON public.reports;
CREATE POLICY reports_select ON public.reports
  FOR SELECT TO authenticated
  USING (reporter_id = public.current_app_user_id() OR public.is_platform_staff());

DROP POLICY IF EXISTS reports_insert ON public.reports;
CREATE POLICY reports_insert ON public.reports
  FOR INSERT TO authenticated
  WITH CHECK (reporter_id = public.current_app_user_id());

DROP POLICY IF EXISTS reports_moderate ON public.reports;
CREATE POLICY reports_moderate ON public.reports
  FOR UPDATE TO authenticated
  USING (public.is_platform_staff());

DROP POLICY IF EXISTS audit_events_staff_select ON public.audit_events;
CREATE POLICY audit_events_staff_select ON public.audit_events
  FOR SELECT TO authenticated
  USING (public.is_platform_staff());
