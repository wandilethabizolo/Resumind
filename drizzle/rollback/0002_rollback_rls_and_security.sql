-- Rollback 0002: Disable RLS policies across public tables (data remains intact)
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'users','sessions','profiles','organizations','organization_members',
    'posts','post_reactions','saved_posts','post_analytics_events','comments',
    'comment_reactions','connections','follows','blocks','trending_keywords',
    'jobs','saved_jobs','cv_documents','cv_versions','cv_analyses',
    'ai_documents','coach_threads','coach_messages','stored_files',
    'ai_interview_sessions','ai_usage_events','job_applications',
    'application_history','interviews','talent_pools','talent_pool_members',
    'conversations','conversation_members','messages','notifications',
    'reports','audit_events'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE IF EXISTS public.%I DISABLE ROW LEVEL SECURITY;', t);
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.are_connected(integer, integer);
DROP FUNCTION IF EXISTS public.is_blocked_between(integer, integer);
DROP FUNCTION IF EXISTS public.is_org_member(integer, text[]);
DROP FUNCTION IF EXISTS public.is_platform_staff();
DROP FUNCTION IF EXISTS public.current_app_role();
DROP FUNCTION IF EXISTS public.current_app_user_id();
