import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { storedFiles } from '../../db/schema.ts';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../../lib/supabase-admin.ts';

export const STORAGE_BUCKETS = {
  CVS: 'cvs',
  POST_VIDEOS: 'post-videos',
  MEDIA_IMAGES: 'media-images',
} as const;

export type StorageBucketName = (typeof STORAGE_BUCKETS)[keyof typeof STORAGE_BUCKETS];

interface BucketPolicyConfig {
  fileSizeLimit: number;
  allowedMimeTypes: string[];
}

const BUCKET_CONFIGS: Record<StorageBucketName, BucketPolicyConfig> = {
  cvs: {
    fileSizeLimit: 10 * 1024 * 1024, // 10 MB
    allowedMimeTypes: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
      'text/markdown',
    ],
  },
  'post-videos': {
    fileSizeLimit: 65 * 1024 * 1024, // 65 MB
    allowedMimeTypes: [
      'video/mp4',
      'video/webm',
      'video/quicktime',
      'video/x-m4v',
      'video/ogg',
      'application/ogg',
    ],
  },
  'media-images': {
    fileSizeLimit: 5 * 1024 * 1024, // 5 MB
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  },
};

const ensuredBuckets = new Set<StorageBucketName>();

export function sanitizeStorageObjectKey(key: string): string | null {
  const normalized = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    return null;
  }
  if (!/^[a-zA-Z0-9._/-]+$/.test(normalized)) {
    return null;
  }
  return normalized;
}

export function buildUserStorageKey(userId: number, originalFilename: string, fallbackExt: string): string {
  const ext = path.extname(originalFilename || '').toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : fallbackExt;
  return `users/${userId}/${crypto.randomUUID()}${safeExt}`;
}

export function buildSnapshotStorageKey(
  applicationId: number,
  originalFilename: string,
  fallbackExt = '.pdf'
): string {
  const ext = path.extname(originalFilename || '').toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : fallbackExt;
  return `snapshots/${applicationId}/${crypto.randomUUID()}${safeExt}`;
}

export async function ensurePrivateBucket(bucket: StorageBucketName): Promise<void> {
  if (ensuredBuckets.has(bucket) || !isSupabaseAdminConfigured()) return;

  const supabase = getSupabaseAdmin();
  const cfg = BUCKET_CONFIGS[bucket];
  const { data: existing, error: listErr } = await supabase.storage.getBucket(bucket);

  if (!existing && listErr) {
    const { error: createErr } = await supabase.storage.createBucket(bucket, {
      public: false,
      fileSizeLimit: cfg.fileSizeLimit,
      allowedMimeTypes: cfg.allowedMimeTypes,
    });
    if (createErr && !/already exists/i.test(createErr.message)) {
      throw new Error(`Unable to provision private storage bucket "${bucket}": ${createErr.message}`);
    }
  } else if (existing && existing.public) {
    await supabase.storage.updateBucket(bucket, {
      public: false,
      fileSizeLimit: cfg.fileSizeLimit,
      allowedMimeTypes: cfg.allowedMimeTypes,
    });
  }

  ensuredBuckets.add(bucket);
}

function getLocalFallbackDir(bucket: StorageBucketName): string {
  const sub =
    bucket === STORAGE_BUCKETS.CVS
      ? 'cvs'
      : bucket === STORAGE_BUCKETS.POST_VIDEOS
        ? 'videos'
        : 'images';
  const dir = path.resolve(process.cwd(), 'uploads', sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveLocalFallbackPath(bucket: StorageBucketName, storageKey: string): string | null {
  const safeKey = sanitizeStorageObjectKey(storageKey);
  if (!safeKey) return null;
  const baseDir = getLocalFallbackDir(bucket);
  const resolved = path.resolve(baseDir, safeKey);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

export async function uploadPrivateObject(params: {
  bucket: StorageBucketName;
  storageKey: string;
  buffer: Buffer;
  mimeType: string;
}): Promise<{ bucket: StorageBucketName; storageKey: string; provider: 'supabase' | 'local' }> {
  const safeKey = sanitizeStorageObjectKey(params.storageKey);
  if (!safeKey) {
    throw new Error('Invalid storage object key');
  }
  const cfg = BUCKET_CONFIGS[params.bucket];
  if (params.buffer.byteLength > cfg.fileSizeLimit) {
    throw new Error(`File exceeds maximum allowed size for ${params.bucket}`);
  }

  if (isSupabaseAdminConfigured()) {
    await ensurePrivateBucket(params.bucket);
    const supabase = getSupabaseAdmin();
    const { error } = await supabase.storage.from(params.bucket).upload(safeKey, params.buffer, {
      contentType: params.mimeType,
      upsert: true,
    });
    if (error) {
      throw new Error(`Storage upload failed (${params.bucket}): ${error.message}`);
    }
    return { bucket: params.bucket, storageKey: safeKey, provider: 'supabase' };
  }

  // Fallback when Supabase admin env vars are not yet configured
  const diskPath = resolveLocalFallbackPath(params.bucket, safeKey);
  if (diskPath) {
    await fs.promises.mkdir(path.dirname(diskPath), { recursive: true });
    await fs.promises.writeFile(diskPath, params.buffer);
  }
  if (getDatabaseConnectionInfo().mode === 'database_url') {
    const scope =
      params.bucket === STORAGE_BUCKETS.CVS
        ? 'cv'
        : params.bucket === STORAGE_BUCKETS.POST_VIDEOS
          ? 'video'
          : 'image';
    if (params.buffer.byteLength <= 12 * 1024 * 1024) {
      await db
        .insert(storedFiles)
        .values({
          storageKey: safeKey,
          scope,
          mimeType: params.mimeType,
          byteSize: params.buffer.byteLength,
          dataBase64: params.buffer.toString('base64'),
        })
        .onConflictDoUpdate({
          target: storedFiles.storageKey,
          set: {
            mimeType: params.mimeType,
            byteSize: params.buffer.byteLength,
            dataBase64: params.buffer.toString('base64'),
          },
        })
        .catch(() => {});
    }
  }
  return { bucket: params.bucket, storageKey: safeKey, provider: 'local' };
}

export async function downloadPrivateObject(params: {
  bucket: StorageBucketName;
  storageKey: string;
}): Promise<{ buffer: Buffer; mimeType?: string } | null> {
  const safeKey = sanitizeStorageObjectKey(params.storageKey);
  if (!safeKey) return null;

  if (isSupabaseAdminConfigured()) {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage.from(params.bucket).download(safeKey);
    if (!error && data) {
      const arrBuf = await data.arrayBuffer();
      return {
        buffer: Buffer.from(arrBuf),
        mimeType: data.type || undefined,
      };
    }
  }

  // Fallback to local disk (supports legacy flat basename and nested paths)
  const nestedPath = resolveLocalFallbackPath(params.bucket, safeKey);
  if (nestedPath && fs.existsSync(nestedPath)) {
    return { buffer: await fs.promises.readFile(nestedPath) };
  }
  const baseDir = getLocalFallbackDir(params.bucket);
  const flatPath = path.resolve(baseDir, path.basename(safeKey));
  if (flatPath.startsWith(baseDir + path.sep) && fs.existsSync(flatPath)) {
    return { buffer: await fs.promises.readFile(flatPath) };
  }

  if (getDatabaseConnectionInfo().mode === 'database_url') {
    const rows = await db
      .select()
      .from(storedFiles)
      .where(eq(storedFiles.storageKey, safeKey))
      .limit(1)
      .catch(() => []);
    if (rows[0]) {
      return {
        buffer: Buffer.from(rows[0].dataBase64, 'base64'),
        mimeType: rows[0].mimeType,
      };
    }
  }

  return null;
}

export async function createPrivateSignedUrl(params: {
  bucket: StorageBucketName;
  storageKey: string;
  expiresInSeconds?: number;
}): Promise<string | null> {
  if (!isSupabaseAdminConfigured()) return null;
  const safeKey = sanitizeStorageObjectKey(params.storageKey);
  if (!safeKey) return null;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage
    .from(params.bucket)
    .createSignedUrl(safeKey, params.expiresInSeconds ?? 60);

  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function copyCvSnapshotObject(params: {
  sourceStorageKey: string;
  applicationId: number;
  fileName: string;
  mimeType: string;
}): Promise<string | null> {
  const safeSource = sanitizeStorageObjectKey(params.sourceStorageKey);
  if (!safeSource) return null;
  const snapshotKey = buildSnapshotStorageKey(params.applicationId, params.fileName);

  if (isSupabaseAdminConfigured()) {
    await ensurePrivateBucket(STORAGE_BUCKETS.CVS);
    const supabase = getSupabaseAdmin();
    const { error } = await supabase.storage
      .from(STORAGE_BUCKETS.CVS)
      .copy(safeSource, snapshotKey);
    if (!error) {
      return snapshotKey;
    }
  }

  const downloaded = await downloadPrivateObject({
    bucket: STORAGE_BUCKETS.CVS,
    storageKey: safeSource,
  });
  if (!downloaded) return null;

  await uploadPrivateObject({
    bucket: STORAGE_BUCKETS.CVS,
    storageKey: snapshotKey,
    buffer: downloaded.buffer,
    mimeType: params.mimeType || downloaded.mimeType || 'application/octet-stream',
  });
  return snapshotKey;
}

export async function removePrivateObject(params: {
  bucket: StorageBucketName;
  storageKey: string;
}): Promise<void> {
  const safeKey = sanitizeStorageObjectKey(params.storageKey);
  if (!safeKey) return;

  if (isSupabaseAdminConfigured()) {
    const supabase = getSupabaseAdmin();
    await supabase.storage.from(params.bucket).remove([safeKey]).catch(() => {});
  }

  const diskPath = resolveLocalFallbackPath(params.bucket, safeKey);
  if (diskPath && fs.existsSync(diskPath)) {
    await fs.promises.unlink(diskPath).catch(() => {});
  }
}
