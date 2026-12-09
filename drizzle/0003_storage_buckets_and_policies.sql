-- ============================================================================
-- Migration 0003: Private Supabase Storage Buckets & Storage RLS Policies
-- Buckets: cvs (private, 10MB), post-videos (private, 65MB), media-images (private, 5MB)
-- Note: Direct Express signed/streamed access via SUPABASE_SECRET_KEY continues to work.
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'cvs',
    'cvs',
    false,
    10485760,
    ARRAY[
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
      'text/markdown'
    ]
  ),
  (
    'post-videos',
    'post-videos',
    false,
    68157440,
    ARRAY[
      'video/mp4',
      'video/webm',
      'video/quicktime',
      'video/x-m4v',
      'video/ogg'
    ]
  ),
  (
    'media-images',
    'media-images',
    false,
    5242880,
    ARRAY[
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif'
    ]
  )
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 1. CVS bucket policies
-- Object path conventions:
--   users/{user_id}/{uuid}.{ext}       (candidate CV vault files)
--   snapshots/{app_id}/{uuid}.{ext}    (immutable CV snapshots copied upon job application)

DROP POLICY IF EXISTS storage_cvs_owner_read ON storage.objects;
CREATE POLICY storage_cvs_owner_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'cvs'
    AND (
      name LIKE ('users/' || public.current_app_user_id()::text || '/%')
      OR EXISTS (
        SELECT 1
        FROM public.job_applications a
        JOIN public.jobs j ON j.id = a.job_id
        WHERE (
          a.cv_storage_key = storage.objects.name
          OR EXISTS (
            SELECT 1 FROM public.cv_documents c
            WHERE c.id = a.cv_document_id AND c.storage_key = storage.objects.name
          )
        )
        AND (a.applicant_id = public.current_app_user_id() OR public.is_org_member(j.organization_id))
      )
    )
  );

DROP POLICY IF EXISTS storage_cvs_owner_write ON storage.objects;
CREATE POLICY storage_cvs_owner_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'cvs'
    AND name LIKE ('users/' || public.current_app_user_id()::text || '/%')
  );

DROP POLICY IF EXISTS storage_cvs_owner_delete ON storage.objects;
CREATE POLICY storage_cvs_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'cvs'
    AND name LIKE ('users/' || public.current_app_user_id()::text || '/%')
  );

-- 2. POST-VIDEOS bucket policies
-- Object path convention: users/{user_id}/{uuid}.{ext}

DROP POLICY IF EXISTS storage_videos_auth_read ON storage.objects;
CREATE POLICY storage_videos_auth_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'post-videos'
    AND (
      name LIKE ('users/' || public.current_app_user_id()::text || '/%')
      OR EXISTS (
        SELECT 1 FROM public.posts p
        WHERE p.video_storage_key = storage.objects.name
          AND p.moderation_status <> 'removed'
          AND NOT public.is_blocked_between(public.current_app_user_id(), p.author_id)
      )
    )
  );

DROP POLICY IF EXISTS storage_videos_owner_write ON storage.objects;
CREATE POLICY storage_videos_owner_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'post-videos'
    AND name LIKE ('users/' || public.current_app_user_id()::text || '/%')
  );

DROP POLICY IF EXISTS storage_videos_owner_delete ON storage.objects;
CREATE POLICY storage_videos_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'post-videos'
    AND name LIKE ('users/' || public.current_app_user_id()::text || '/%')
  );

-- 3. MEDIA-IMAGES bucket policies
-- Object path conventions:
--   users/{user_id}/{uuid}.{ext}
--   organizations/{org_id}/{uuid}.{ext}

DROP POLICY IF EXISTS storage_images_auth_read ON storage.objects;
CREATE POLICY storage_images_auth_read ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'media-images');

DROP POLICY IF EXISTS storage_images_owner_write ON storage.objects;
CREATE POLICY storage_images_owner_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'media-images'
    AND name LIKE ('users/' || public.current_app_user_id()::text || '/%')
  );

DROP POLICY IF EXISTS storage_images_owner_delete ON storage.objects;
CREATE POLICY storage_images_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'media-images'
    AND name LIKE ('users/' || public.current_app_user_id()::text || '/%')
  );
