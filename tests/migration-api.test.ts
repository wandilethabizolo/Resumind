import assert from 'node:assert/strict';
import test from 'node:test';
import { getDatabaseConnectionInfo } from '../src/db/index.ts';
import { getSupabaseAdminConfigStatus } from '../src/lib/supabase-admin.ts';
import { numericIdFromUid } from '../src/shared/ids.ts';
import {
  STORAGE_BUCKETS,
  buildSnapshotStorageKey,
  buildUserStorageKey,
  sanitizeStorageObjectKey,
} from '../src/server/services/supabaseStorage.ts';

test('Storage key sanitization prevents traversal and enforces safe paths', () => {
  assert.equal(sanitizeStorageObjectKey('../secret.pdf'), null);
  assert.equal(sanitizeStorageObjectKey('users/1/../../etc/passwd'), null);
  assert.equal(sanitizeStorageObjectKey('users/1/bad space.pdf'), null);
  assert.equal(sanitizeStorageObjectKey('/users/42/cv.pdf'), 'users/42/cv.pdf');
  assert.equal(sanitizeStorageObjectKey('users\\42\\cv.pdf'), 'users/42/cv.pdf');

  const userKey = buildUserStorageKey(19, 'resume.DOCX', '.pdf');
  assert.match(userKey, /^users\/19\/[0-9a-f-]+\.docx$/);

  const snapKey = buildSnapshotStorageKey(88, 'application-cv.pdf');
  assert.match(snapKey, /^snapshots\/88\/[0-9a-f-]+\.pdf$/);

  assert.equal(STORAGE_BUCKETS.CVS, 'cvs');
  assert.equal(STORAGE_BUCKETS.POST_VIDEOS, 'post-videos');
  assert.equal(STORAGE_BUCKETS.MEDIA_IMAGES, 'media-images');
});

test('Configuration helpers report structured diagnostics without throwing', () => {
  const dbInfo = getDatabaseConnectionInfo();
  assert.ok(['database_url', 'legacy_sql', 'unconfigured'].includes(dbInfo.mode));
  assert.ok(Array.isArray(dbInfo.issues));

  const sbAdmin = getSupabaseAdminConfigStatus();
  assert.equal(typeof sbAdmin.configured, 'boolean');
  assert.ok(Array.isArray(sbAdmin.issues));

  const a = numericIdFromUid('uid-abc-123');
  const b = numericIdFromUid('uid-abc-123');
  assert.equal(a, b);
  assert.ok(a > 0);
});

test('Dual-mode REST API routes respond safely without PostgreSQL crashes', async (t) => {
  const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
  let reachable = false;
  try {
    const h = await fetch(`${baseUrl}/api/health`);
    reachable = h.ok;
  } catch {
    reachable = false;
  }

  if (!reachable) {
    t.skip('Live server on port 3000 not running during isolated unit run');
    return;
  }

  const unauthDownload = await fetch(`${baseUrl}/api/career/cvs/1/download`);
  assert.equal(unauthDownload.status, 401);

  const unauthVideoNested = await fetch(`${baseUrl}/api/feed/media/video/users/1/test.mp4`);
  assert.equal(unauthVideoNested.status, 401);

  const unauthVideoFlat = await fetch(`${baseUrl}/api/feed/media/video/test.mp4`);
  assert.equal(unauthVideoFlat.status, 401);
});
