-- Rollback 0003: Remove storage object policies (does NOT delete buckets or stored user files)
DROP POLICY IF EXISTS storage_cvs_owner_read ON storage.objects;
DROP POLICY IF EXISTS storage_cvs_owner_write ON storage.objects;
DROP POLICY IF EXISTS storage_cvs_owner_delete ON storage.objects;
DROP POLICY IF EXISTS storage_videos_auth_read ON storage.objects;
DROP POLICY IF EXISTS storage_videos_owner_write ON storage.objects;
DROP POLICY IF EXISTS storage_videos_owner_delete ON storage.objects;
DROP POLICY IF EXISTS storage_images_auth_read ON storage.objects;
DROP POLICY IF EXISTS storage_images_owner_write ON storage.objects;
DROP POLICY IF EXISTS storage_images_owner_delete ON storage.objects;
