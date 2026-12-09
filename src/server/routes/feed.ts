import { Router } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import {
  blocks,
  commentReactions,
  comments,
  connections,
  organizations,
  postAnalyticsEvents,
  postReactions,
  posts,
  profiles,
  savedPosts,
  users,
} from '../../db/schema.ts';
import { isSupabaseAdminConfigured } from '../../lib/supabase-admin.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import { resolveSafeDiskPath } from '../services/fileStore.ts';
import { createNotification } from '../services/notifications.ts';
import {
  buildUserStorageKey,
  createPrivateSignedUrl,
  downloadPrivateObject,
  removePrivateObject,
  sanitizeStorageObjectKey,
  STORAGE_BUCKETS,
  uploadPrivateObject,
} from '../services/supabaseStorage.ts';
import { emitToAll } from '../socket.ts';

const router = Router();

const MAX_VIDEO_DURATION_SECONDS = 180;
const MAX_VIDEO_BYTES = 65 * 1024 * 1024;
const VIDEO_UPLOAD_DIR = path.resolve(process.cwd(), 'uploads', 'videos');
fs.mkdirSync(VIDEO_UPLOAD_DIR, { recursive: true });

const VIDEO_EXT_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.ogv': 'video/ogg',
};

const IMAGE_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
  'video/ogg',
  'application/ogg',
]);

const REACTION_TYPES = [
  'like',
  'love',
  'celebrate',
  'support',
  'insightful',
  'funny',
  'dislike',
  'hate',
] as const;

const videoStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(VIDEO_UPLOAD_DIR, { recursive: true });
    cb(null, VIDEO_UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ext in VIDEO_EXT_MIME ? ext : '.mp4';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const uploadVideo = multer({
  storage: videoStorage,
  limits: { fileSize: MAX_VIDEO_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (ALLOWED_VIDEO_MIMES.has(mime) || ext in VIDEO_EXT_MIME) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported video format. Upload MP4, WebM, MOV, or OGG video.'));
    }
  },
});

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

function parseMvhdDuration(buf: Buffer): number | null {
  const idx = buf.indexOf('mvhd');
  if (idx < 4 || idx + 28 >= buf.length) return null;
  const version = buf[idx + 4];
  if (version === 0 && idx + 24 <= buf.length) {
    const timescale = buf.readUInt32BE(idx + 16);
    const duration = buf.readUInt32BE(idx + 20);
    if (timescale > 0 && duration > 0) return duration / timescale;
  } else if (version === 1 && idx + 36 <= buf.length) {
    const timescale = buf.readUInt32BE(idx + 24);
    const durHi = buf.readUInt32BE(idx + 28);
    const durLo = buf.readUInt32BE(idx + 32);
    const duration = durHi * 2 ** 32 + durLo;
    if (timescale > 0 && duration > 0) return duration / timescale;
  }
  return null;
}

function inspectMp4DurationSeconds(filePath: string): number | null {
  try {
    const stat = fs.statSync(filePath);
    const chunkSize = Math.min(512 * 1024, stat.size);
    const fd = fs.openSync(filePath, 'r');
    try {
      const head = Buffer.alloc(chunkSize);
      fs.readSync(fd, head, 0, chunkSize, 0);
      const fromHead = parseMvhdDuration(head);
      if (fromHead !== null) return fromHead;

      if (stat.size > chunkSize) {
        const tailStart = Math.max(0, stat.size - chunkSize);
        const tail = Buffer.alloc(stat.size - tailStart);
        fs.readSync(fd, tail, 0, tail.length, tailStart);
        return parseMvhdDuration(tail);
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // ignore inspection failure for non-ISO BMFF formats (e.g. WebM)
  }
  return null;
}

async function maybeUploadPostImage(
  userId: number,
  rawImageUrl: string | null | undefined
): Promise<{ imageUrl: string | null; imageStorageKey: string | null }> {
  const trimmed = (rawImageUrl || '').trim();
  if (!trimmed) return { imageUrl: null, imageStorageKey: null };

  if (trimmed.startsWith('data:image/') && isSupabaseAdminConfigured()) {
    const match = /^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i.exec(trimmed);
    if (match) {
      const mimeType = match[1].toLowerCase();
      const ext = IMAGE_MIME_EXT[mimeType] || '.png';
      const buf = Buffer.from(match[2], 'base64');
      if (buf.byteLength > 0 && buf.byteLength <= 5 * 1024 * 1024) {
        const storageKey = buildUserStorageKey(userId, `post-image${ext}`, ext);
        await uploadPrivateObject({
          bucket: STORAGE_BUCKETS.MEDIA_IMAGES,
          storageKey,
          buffer: buf,
          mimeType,
        });
        const signed = await createPrivateSignedUrl({
          bucket: STORAGE_BUCKETS.MEDIA_IMAGES,
          storageKey,
          expiresInSeconds: 3600,
        });
        return {
          imageUrl: signed || trimmed,
          imageStorageKey: storageKey,
        };
      }
    }
  }

  return {
    imageUrl: trimmed.slice(0, 600000),
    imageStorageKey: null,
  };
}

function extractVideoStorageKeyFromUrl(videoUrl: string | null | undefined): string | null {
  if (!videoUrl) return null;
  const prefix = '/api/feed/media/video/';
  if (!videoUrl.startsWith(prefix)) return null;
  return sanitizeStorageObjectKey(videoUrl.slice(prefix.length));
}

async function getBlockedPeerIds(userId: number): Promise<Set<number>> {
  const rows = await db
    .select({ blockerId: blocks.blockerId, blockedId: blocks.blockedId })
    .from(blocks)
    .where(or(eq(blocks.blockerId, userId), eq(blocks.blockedId, userId)));
  const set = new Set<number>();
  for (const r of rows) {
    set.add(r.blockerId === userId ? r.blockedId : r.blockerId);
  }
  return set;
}

async function getConnectedPeerIds(userId: number): Promise<Set<number>> {
  const rows = await db
    .select({ requesterId: connections.requesterId, recipientId: connections.recipientId })
    .from(connections)
    .where(
      and(
        eq(connections.status, 'accepted'),
        or(eq(connections.requesterId, userId), eq(connections.recipientId, userId))
      )
    );
  const set = new Set<number>();
  for (const r of rows) {
    set.add(r.requesterId === userId ? r.recipientId : r.requesterId);
  }
  return set;
}

router.get('/', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({
      posts: [],
      hasMore: false,
      totalMatching: 0,
      trendingTopics: [],
      suggestedOrganizations: [],
    });
  }

  const userId = req.dbUser!.id;
  const scope = typeof req.query.scope === 'string' ? req.query.scope : 'all';
  const topicFilter = typeof req.query.topic === 'string' ? req.query.topic.trim() : '';
  const savedOnly = req.query.saved === 'true';
  const authorFilter = req.query.authorId ? Number(req.query.authorId) : null;
  const postFilter = req.query.postId ? Number(req.query.postId) : null;
  const limitParam = Math.min(30, Math.max(1, Number(req.query.limit) || 12));
  const offsetParam = Math.max(0, Number(req.query.offset) || 0);

  const [blockedIds, connectedIds, allApprovedPosts, orgRows, reactionRows, savedRows, commentCounts] =
    await Promise.all([
      getBlockedPeerIds(userId),
      getConnectedPeerIds(userId),
      db
        .select({
          post: posts,
          authorName: users.fullName,
          authorStatus: users.status,
          authorHeadline: profiles.headline,
          authorAvatar: profiles.avatarUrl,
          authorLocation: profiles.location,
          authorCountry: profiles.country,
        })
        .from(posts)
        .innerJoin(users, eq(users.id, posts.authorId))
        .leftJoin(profiles, eq(profiles.userId, posts.authorId))
        .where(and(eq(posts.moderationStatus, 'approved'), eq(users.status, 'active')))
        .orderBy(desc(posts.createdAt))
        .limit(200),
      db
        .select()
        .from(organizations)
        .where(eq(organizations.status, 'active'))
        .limit(40),
      db
        .select({
          postId: postReactions.postId,
          userId: postReactions.userId,
          type: postReactions.type,
        })
        .from(postReactions),
      db
        .select({ postId: savedPosts.postId })
        .from(savedPosts)
        .where(eq(savedPosts.userId, userId)),
      db
        .select({
          postId: comments.postId,
          count: sql<number>`count(*)::int`,
        })
        .from(comments)
        .where(eq(comments.moderationStatus, 'approved'))
        .groupBy(comments.postId),
    ]);

  const orgLookup = new Map<number, { id: number; name: string; verified: boolean }>();
  const suggestedOrganizations: Array<{
    id: number;
    name: string;
    industry: string;
    location: string;
    country: string;
    verified: boolean;
  }> = [];

  for (const o of orgRows) {
    orgLookup.set(o.id, { id: o.id, name: o.name, verified: o.verified });
    if (suggestedOrganizations.length < 4) {
      suggestedOrganizations.push({
        id: o.id,
        name: o.name,
        industry: o.industry,
        location: o.location,
        country: o.country,
        verified: o.verified,
      });
    }
  }

  const reactionCountMap = new Map<number, number>();
  const reactionBreakdownMap = new Map<number, Record<string, number>>();
  const userReactionMap = new Map<number, string>();
  for (const r of reactionRows) {
    reactionCountMap.set(r.postId, (reactionCountMap.get(r.postId) ?? 0) + 1);
    const b = reactionBreakdownMap.get(r.postId) ?? {};
    b[r.type] = (b[r.type] ?? 0) + 1;
    reactionBreakdownMap.set(r.postId, b);
    if (r.userId === userId) {
      userReactionMap.set(r.postId, r.type);
    }
  }

  const savedSet = new Set<number>(savedRows.map((s) => s.postId));
  const commentCountMap = new Map<number, number>(commentCounts.map((c) => [c.postId, c.count]));
  const topicCounts = new Map<string, number>();

  for (const row of allApprovedPosts) {
    const t = row.post.topic || 'General';
    topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
  }

  const visibleRows = allApprovedPosts.filter((row) => {
    const p = row.post;
    if (blockedIds.has(p.authorId)) return false;
    if (postFilter && p.id !== postFilter) return false;
    if (authorFilter && p.authorId !== authorFilter) return false;
    if (p.visibility === 'connections' || scope === 'connections') {
      if (p.authorId !== userId && !connectedIds.has(p.authorId)) return false;
    }
    if (topicFilter && p.topic.toLowerCase() !== topicFilter.toLowerCase()) return false;
    if (savedOnly && !savedSet.has(p.id)) return false;
    return true;
  });

  const paged = visibleRows.slice(offsetParam, offsetParam + limitParam);
  const hasMore = visibleRows.length > offsetParam + limitParam;
  const trendingTopics = Array.from(topicCounts.entries())
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const formatted = await Promise.all(
    paged.map(async (row) => {
      const p = row.post;
      let resolvedImageUrl = p.imageUrl || null;
      if (p.imageStorageKey && isSupabaseAdminConfigured()) {
        const signed = await createPrivateSignedUrl({
          bucket: STORAGE_BUCKETS.MEDIA_IMAGES,
          storageKey: p.imageStorageKey,
          expiresInSeconds: 3600,
        }).catch(() => null);
        if (signed) resolvedImageUrl = signed;
      }
      const locParts = [row.authorLocation || '', row.authorCountry || ''].filter(Boolean);

      return {
        id: p.id,
        authorId: p.authorId,
        authorName: row.authorName,
        authorHeadline: row.authorHeadline || '',
        authorAvatar: row.authorAvatar || '',
        authorLocation: locParts.join(', '),
        organizationId: p.organizationId ?? null,
        organization: p.organizationId ? orgLookup.get(p.organizationId) ?? null : null,
        content: p.content,
        imageUrl: resolvedImageUrl,
        videoUrl: p.videoUrl ?? null,
        videoDurationSeconds: p.videoDurationSeconds ?? null,
        topic: p.topic || 'General',
        postType: p.postType || 'update',
        repostOfId: p.repostOfId ?? null,
        visibility: p.visibility || 'public',
        viewsCount: p.viewsCount,
        clicksCount: p.clicksCount,
        commentCount: commentCountMap.get(p.id) ?? 0,
        reactionCount: reactionCountMap.get(p.id) ?? 0,
        reactionBreakdown: reactionBreakdownMap.get(p.id) ?? {},
        userReaction: userReactionMap.get(p.id) ?? null,
        isSaved: savedSet.has(p.id),
        createdAt: p.createdAt.toISOString(),
      };
    })
  );

  res.json({
    posts: formatted,
    hasMore,
    totalMatching: visibleRows.length,
    trendingTopics,
    suggestedOrganizations,
  });
});

router.post('/media/video', requireAuth, (req: AuthRequest, res) => {
  uploadVideo.single('video')(req, res, async (err: unknown) => {
    if (err) {
      const msg =
        err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
          ? 'Video file exceeds the 65 MB upload limit.'
          : err instanceof Error
            ? err.message
            : 'Unable to upload video.';
      return res.status(400).json({ error: msg });
    }
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No video file attached.' });
    }

    const clientDuration = Number(req.body?.durationSeconds);
    const detectedDuration = inspectMp4DurationSeconds(file.path);
    const effectiveDuration = detectedDuration ?? clientDuration;

    if (
      !Number.isFinite(clientDuration) ||
      clientDuration <= 0 ||
      clientDuration > MAX_VIDEO_DURATION_SECONDS ||
      (detectedDuration !== null && detectedDuration > MAX_VIDEO_DURATION_SECONDS + 0.5)
    ) {
      fs.unlink(file.path, () => {});
      return res.status(400).json({
        error: 'Videos cannot exceed 3 minutes (180 seconds).',
      });
    }

    try {
      const ext = path.extname(file.originalname || file.filename).toLowerCase() || '.mp4';
      const safeExt = ext in VIDEO_EXT_MIME ? ext : '.mp4';
      const mimeType = VIDEO_EXT_MIME[safeExt] || file.mimetype || 'video/mp4';

      if (isSupabaseAdminConfigured() || isPostgresActive()) {
        const buffer = await fs.promises.readFile(file.path);
        const storageKey = buildUserStorageKey(req.dbUser!.id, `video${safeExt}`, safeExt);
        await uploadPrivateObject({
          bucket: STORAGE_BUCKETS.POST_VIDEOS,
          storageKey,
          buffer,
          mimeType,
        });
        fs.unlink(file.path, () => {});

        return res.status(201).json({
          videoUrl: `/api/feed/media/video/${storageKey}`,
          durationSeconds: Math.min(
            MAX_VIDEO_DURATION_SECONDS,
            Math.max(1, Math.round(effectiveDuration))
          ),
        });
      }

      return res.status(201).json({
        videoUrl: `/api/feed/media/video/${file.filename}`,
        durationSeconds: Math.min(
          MAX_VIDEO_DURATION_SECONDS,
          Math.max(1, Math.round(effectiveDuration))
        ),
      });
    } catch (uploadErr) {
      fs.unlink(file.path, () => {});
      console.error('Video storage upload failed:', uploadErr);
      return res.status(500).json({ error: 'Unable to store uploaded video.' });
    }
  });
});

async function handleStreamVideo(req: AuthRequest, res: import('express').Response, rawKey: string) {
  try {
    const safeKey = sanitizeStorageObjectKey(rawKey);
    if (!safeKey || !/\.(mp4|webm|mov|m4v|ogv|ogg)$/i.test(safeKey)) {
      return res.status(400).json({ error: 'Invalid video path' });
    }

    const ext = path.extname(safeKey).toLowerCase();
    const contentType = VIDEO_EXT_MIME[ext] || 'video/mp4';
    const range = req.headers.range;
    const fileNameOnly = path.basename(safeKey);

    if (isSupabaseAdminConfigured()) {
      const obj = await downloadPrivateObject({
        bucket: STORAGE_BUCKETS.POST_VIDEOS,
        storageKey: safeKey,
      });
      if (!obj) {
        return res.status(404).json({ error: 'Video not found' });
      }
      const totalSize = obj.buffer.byteLength;
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', obj.mimeType || contentType);
      res.setHeader('Content-Disposition', `inline; filename="${fileNameOnly}"`);

      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!match) return res.status(416).end();
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : totalSize - 1;
        if (start >= totalSize || start > end) return res.status(416).end();
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', end - start + 1);
        return res.send(obj.buffer.subarray(start, end + 1));
      }

      res.setHeader('Content-Length', totalSize);
      return res.send(obj.buffer);
    }

    const diskPath =
      resolveSafeDiskPath(VIDEO_UPLOAD_DIR, safeKey) ||
      resolveSafeDiskPath(VIDEO_UPLOAD_DIR, fileNameOnly);
    if (diskPath && fs.existsSync(diskPath)) {
      const stat = fs.statSync(diskPath);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `inline; filename="${fileNameOnly}"`);

      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!match) return res.status(416).end();
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
        if (start >= stat.size || start > end) return res.status(416).end();
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', end - start + 1);
        return fs.createReadStream(diskPath, { start, end }).pipe(res);
      }

      res.setHeader('Content-Length', stat.size);
      return fs.createReadStream(diskPath).pipe(res);
    }

    const storedObj = await downloadPrivateObject({
      bucket: STORAGE_BUCKETS.POST_VIDEOS,
      storageKey: safeKey,
    });
    if (!storedObj) {
      return res.status(404).json({ error: 'Video not found' });
    }
    res.setHeader('Content-Type', storedObj.mimeType || contentType);
    res.setHeader('Content-Disposition', `inline; filename="${fileNameOnly}"`);
    res.setHeader('Content-Length', storedObj.buffer.byteLength);
    return res.send(storedObj.buffer);
  } catch (err) {
    console.error('Video stream error:', err);
    return res.status(500).json({ error: 'Unable to stream video' });
  }
}

router.get('/media/video/users/:userId/:filename', requireAuth, async (req: AuthRequest, res) => {
  return handleStreamVideo(req, res, `users/${req.params.userId}/${req.params.filename}`);
});

router.get('/media/video/:filename', requireAuth, async (req: AuthRequest, res) => {
  const filename = String(req.params.filename || '');
  if (!/^[a-f0-9-]+\.(mp4|webm|mov|m4v|ogv|ogg)$/i.test(filename)) {
    return res.status(400).json({ error: 'Invalid video filename' });
  }
  return handleStreamVideo(req, res, filename);
});

router.post('/notify-new-post', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.body?.postId);
  if (Number.isInteger(postId) && postId > 0) {
    emitToAll('post:new', {
      postId,
      authorId: req.dbUser!.id,
      createdAt: new Date().toISOString(),
    });
  }
  res.json({ emitted: true });
});

router.post('/', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    content: z.string().trim().min(1).max(5000),
    topic: z.string().trim().max(80).optional(),
    postType: z.enum(['update', 'achievement', 'article', 'repost']).default('update'),
    repostOfId: z.number().int().positive().nullable().optional(),
    organizationId: z.number().int().positive().nullable().optional(),
    visibility: z.enum(['public', 'connections']).default('public'),
    imageUrl: z.string().max(650000).nullable().optional(),
    videoUrl: z.string().max(1000).nullable().optional(),
    videoDurationSeconds: z.number().int().min(1).max(MAX_VIDEO_DURATION_SECONDS).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Post content cannot be empty' });
  }

  if (!isPostgresActive()) {
    return res.status(503).json({ error: 'PostgreSQL database is not configured' });
  }

  const userId = req.dbUser!.id;
  const data = parsed.data;
  const uploadedImg = await maybeUploadPostImage(userId, data.imageUrl);
  const videoStorageKey = extractVideoStorageKeyFromUrl(data.videoUrl);

  const [created] = await db
    .insert(posts)
    .values({
      authorId: userId,
      organizationId: data.organizationId ?? null,
      content: data.content,
      imageUrl: uploadedImg.imageUrl,
      imageStorageKey: uploadedImg.imageStorageKey,
      videoUrl: data.videoUrl || null,
      videoStorageKey,
      videoDurationSeconds: data.videoUrl ? data.videoDurationSeconds ?? null : null,
      topic: data.topic || 'General',
      postType: data.postType,
      repostOfId: data.repostOfId ?? null,
      visibility: data.visibility,
      moderationStatus: 'approved',
    })
    .returning();

  const [prof, org] = await Promise.all([
    db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1).then((r) => r[0]),
    created.organizationId
      ? db
          .select({ id: organizations.id, name: organizations.name, verified: organizations.verified })
          .from(organizations)
          .where(eq(organizations.id, created.organizationId))
          .limit(1)
          .then((r) => r[0] || null)
      : Promise.resolve(null),
  ]);

  if (created.visibility === 'public') {
    emitToAll('post:new', {
      postId: created.id,
      authorId: userId,
      createdAt: created.createdAt.toISOString(),
    });
  }

  res.status(201).json({
    post: {
      id: created.id,
      authorId: userId,
      authorName: req.dbUser!.fullName,
      authorHeadline: prof?.headline || '',
      authorAvatar: prof?.avatarUrl || '',
      authorLocation: [prof?.location || '', prof?.country || ''].filter(Boolean).join(', '),
      organizationId: created.organizationId,
      organization: org,
      content: created.content,
      imageUrl: created.imageUrl,
      videoUrl: created.videoUrl,
      videoDurationSeconds: created.videoDurationSeconds,
      topic: created.topic,
      postType: created.postType,
      repostOfId: created.repostOfId,
      visibility: created.visibility,
      viewsCount: 0,
      clicksCount: 0,
      commentCount: 0,
      reactionCount: 0,
      reactionBreakdown: {},
      userReaction: null,
      isSaved: false,
      createdAt: created.createdAt.toISOString(),
    },
  });
});

router.patch('/:id', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) {
    return res.status(400).json({ error: 'Invalid post ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Post not found' });
  }

  const [existing] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!existing) {
    return res.status(404).json({ error: 'Post not found' });
  }
  if (existing.authorId !== req.dbUser!.id) {
    return res.status(403).json({ error: 'You can only edit your own posts' });
  }

  const schema = z.object({
    content: z.string().trim().min(1).max(5000).optional(),
    topic: z.string().trim().max(80).optional(),
    postType: z.enum(['update', 'achievement', 'article', 'repost']).optional(),
    visibility: z.enum(['public', 'connections']).optional(),
    imageUrl: z.string().max(650000).nullable().optional(),
    videoUrl: z.string().max(1000).nullable().optional(),
    videoDurationSeconds: z.number().int().min(1).max(MAX_VIDEO_DURATION_SECONDS).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid post update payload' });
  }
  const body = parsed.data;

  let nextImageUrl = existing.imageUrl;
  let nextImageKey = existing.imageStorageKey;
  if (body.imageUrl !== undefined) {
    if (body.imageUrl === null || body.imageUrl === '') {
      if (existing.imageStorageKey) {
        void removePrivateObject({
          bucket: STORAGE_BUCKETS.MEDIA_IMAGES,
          storageKey: existing.imageStorageKey,
        });
      }
      nextImageUrl = null;
      nextImageKey = null;
    } else if (body.imageUrl !== existing.imageUrl) {
      const uploadedImg = await maybeUploadPostImage(req.dbUser!.id, body.imageUrl);
      nextImageUrl = uploadedImg.imageUrl;
      nextImageKey = uploadedImg.imageStorageKey;
    }
  }

  const nextVideoUrl = body.videoUrl !== undefined ? body.videoUrl || null : existing.videoUrl;
  const nextVideoKey =
    body.videoUrl !== undefined
      ? extractVideoStorageKeyFromUrl(nextVideoUrl)
      : existing.videoStorageKey;
  if (body.videoUrl !== undefined && existing.videoStorageKey && existing.videoStorageKey !== nextVideoKey) {
    void removePrivateObject({
      bucket: STORAGE_BUCKETS.POST_VIDEOS,
      storageKey: existing.videoStorageKey,
    });
  }

  const [updated] = await db
    .update(posts)
    .set({
      content: body.content ?? existing.content,
      topic: body.topic ? body.topic || 'General' : existing.topic,
      postType: body.postType ?? existing.postType,
      visibility: body.visibility ?? existing.visibility,
      imageUrl: nextImageUrl,
      imageStorageKey: nextImageKey,
      videoUrl: nextVideoUrl,
      videoStorageKey: nextVideoKey,
      videoDurationSeconds: nextVideoUrl
        ? body.videoDurationSeconds !== undefined
          ? body.videoDurationSeconds
          : existing.videoDurationSeconds
        : null,
      updatedAt: new Date(),
    })
    .where(eq(posts.id, postId))
    .returning();

  res.json({ post: updated });
});

router.delete('/:id', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) {
    return res.status(400).json({ error: 'Invalid post ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Post not found' });
  }

  const [existing] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!existing) {
    return res.status(404).json({ error: 'Post not found' });
  }
  const isStaff = ['moderator', 'admin', 'superadmin'].includes(req.dbUser!.role);
  if (existing.authorId !== req.dbUser!.id && !isStaff) {
    return res.status(403).json({ error: 'You can only delete your own posts' });
  }

  if (existing.videoStorageKey) {
    void removePrivateObject({
      bucket: STORAGE_BUCKETS.POST_VIDEOS,
      storageKey: existing.videoStorageKey,
    });
  }
  if (existing.imageStorageKey) {
    void removePrivateObject({
      bucket: STORAGE_BUCKETS.MEDIA_IMAGES,
      storageKey: existing.imageStorageKey,
    });
  }

  await db.delete(posts).where(eq(posts.id, postId));
  res.json({ deleted: true });
});

router.post('/:id/react', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  const parsed = z.object({ type: z.enum(REACTION_TYPES).default('like') }).safeParse(req.body || {});
  if (!Number.isInteger(postId) || postId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid post reaction payload' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Post not found' });
  }

  const [post] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!post || post.moderationStatus === 'removed') {
    return res.status(404).json({ error: 'Post not found' });
  }

  const userId = req.dbUser!.id;
  const type = parsed.data.type;
  const [existing] = await db
    .select()
    .from(postReactions)
    .where(and(eq(postReactions.postId, postId), eq(postReactions.userId, userId)))
    .limit(1);

  let reacted = false;
  let activeType: string | null = null;

  if (existing) {
    if (existing.type === type) {
      await db.delete(postReactions).where(eq(postReactions.id, existing.id));
    } else {
      await db.update(postReactions).set({ type }).where(eq(postReactions.id, existing.id));
      reacted = true;
      activeType = type;
    }
  } else {
    await db.insert(postReactions).values({ postId, userId, type });
    reacted = true;
    activeType = type;

    await createNotification({
      userId: post.authorId,
      actorId: userId,
      type: 'post_reaction',
      title: `${req.dbUser!.fullName} reacted (${type}) to your update`,
      linkTab: 'home',
      entityId: postId,
    });
  }

  const allReacts = await db
    .select({ type: postReactions.type })
    .from(postReactions)
    .where(eq(postReactions.postId, postId));
  const reactionBreakdown: Record<string, number> = {};
  for (const r of allReacts) {
    reactionBreakdown[r.type] = (reactionBreakdown[r.type] ?? 0) + 1;
  }

  res.json({
    reacted,
    type: activeType,
    reactionCount: allReacts.length,
    reactionBreakdown,
  });
});

router.post('/:id/save', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) {
    return res.status(400).json({ error: 'Invalid post ID' });
  }
  if (!isPostgresActive()) {
    return res.json({ saved: true });
  }

  const userId = req.dbUser!.id;
  const [existing] = await db
    .select({ id: savedPosts.id })
    .from(savedPosts)
    .where(and(eq(savedPosts.postId, postId), eq(savedPosts.userId, userId)))
    .limit(1);

  if (existing) {
    await db.delete(savedPosts).where(eq(savedPosts.id, existing.id));
    return res.json({ saved: false });
  }

  await db.insert(savedPosts).values({ postId, userId }).onConflictDoNothing();
  res.json({ saved: true });
});

router.post('/:id/track', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  const eventType = req.body?.event === 'click' ? 'click' : 'view';
  if (!Number.isInteger(postId) || postId <= 0 || !isPostgresActive()) {
    return res.json({ tracked: false, viewsCount: 0, clicksCount: 0 });
  }

  const [post] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!post) {
    return res.json({ tracked: false, viewsCount: 0, clicksCount: 0 });
  }

  const userId = req.dbUser!.id;
  if (eventType === 'view') {
    const fifteenMinsAgo = new Date(Date.now() - 15 * 60 * 1000);
    const [recentView] = await db
      .select({ id: postAnalyticsEvents.id })
      .from(postAnalyticsEvents)
      .where(
        and(
          eq(postAnalyticsEvents.postId, postId),
          eq(postAnalyticsEvents.userId, userId),
          eq(postAnalyticsEvents.eventType, 'view'),
          sql`${postAnalyticsEvents.createdAt} > ${fifteenMinsAgo}`
        )
      )
      .limit(1);

    if (recentView) {
      return res.json({
        tracked: false,
        viewsCount: post.viewsCount,
        clicksCount: post.clicksCount,
      });
    }
  }

  await db.insert(postAnalyticsEvents).values({ postId, userId, eventType });
  const [updated] = await db
    .update(posts)
    .set(
      eventType === 'view'
        ? { viewsCount: sql`${posts.viewsCount} + 1` }
        : { clicksCount: sql`${posts.clicksCount} + 1` }
    )
    .where(eq(posts.id, postId))
    .returning({ viewsCount: posts.viewsCount, clicksCount: posts.clicksCount });

  res.json({
    tracked: true,
    viewsCount: updated?.viewsCount ?? post.viewsCount,
    clicksCount: updated?.clicksCount ?? post.clicksCount,
  });
});

router.get('/:id/analytics', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) {
    return res.status(400).json({ error: 'Invalid post ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Post not found' });
  }

  const [post] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!post) {
    return res.status(404).json({ error: 'Post not found' });
  }
  const isStaff = ['moderator', 'admin', 'superadmin'].includes(req.dbUser!.role);
  if (post.authorId !== req.dbUser!.id && !isStaff) {
    return res.status(403).json({ error: 'You can only view analytics for your own posts' });
  }

  const [reactRows, commentRow, savesRow, repostsRow, uniqueViewersRow] = await Promise.all([
    db.select({ type: postReactions.type }).from(postReactions).where(eq(postReactions.postId, postId)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(comments)
      .where(and(eq(comments.postId, postId), eq(comments.moderationStatus, 'approved')))
      .then((r) => r[0]?.count ?? 0),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(savedPosts)
      .where(eq(savedPosts.postId, postId))
      .then((r) => r[0]?.count ?? 0),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(posts)
      .where(eq(posts.repostOfId, postId))
      .then((r) => r[0]?.count ?? 0),
    db
      .select({ count: sql<number>`count(distinct ${postAnalyticsEvents.userId})::int` })
      .from(postAnalyticsEvents)
      .where(and(eq(postAnalyticsEvents.postId, postId), eq(postAnalyticsEvents.eventType, 'view')))
      .then((r) => r[0]?.count ?? 0),
  ]);

  const reactionBreakdown: Record<string, number> = {};
  for (const r of reactRows) {
    reactionBreakdown[r.type] = (reactionBreakdown[r.type] ?? 0) + 1;
  }

  const reactionsCount = reactRows.length;
  const viewsCount = post.viewsCount;
  const clicksCount = post.clicksCount;
  const totalEngagements = reactionsCount + commentRow + savesRow + repostsRow;

  res.json({
    analytics: {
      postId,
      contentPreview:
        post.content.length > 140 ? `${post.content.slice(0, 140).trim()}...` : post.content,
      topic: post.topic || 'General',
      visibility: post.visibility,
      createdAt: post.createdAt.toISOString(),
      viewsCount,
      uniqueViewers: Math.max(uniqueViewersRow, viewsCount > 0 ? 1 : 0),
      clicksCount,
      reactionsCount,
      reactionBreakdown,
      commentsCount: commentRow,
      savesCount: savesRow,
      repostsCount: repostsRow,
      totalEngagements,
      ctr: viewsCount > 0 ? Number(((clicksCount / viewsCount) * 100).toFixed(1)) : 0,
      engagementRate:
        viewsCount > 0
          ? Number((((totalEngagements + clicksCount) / viewsCount) * 100).toFixed(1))
          : 0,
    },
  });
});

router.get('/:id/comments', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0 || !isPostgresActive()) {
    return res.json({ comments: [] });
  }

  const userId = req.dbUser!.id;
  const [blockedIds, rows] = await Promise.all([
    getBlockedPeerIds(userId),
    db
      .select({
        comment: comments,
        authorName: users.fullName,
        authorHeadline: profiles.headline,
        authorAvatar: profiles.avatarUrl,
      })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.authorId))
      .leftJoin(profiles, eq(profiles.userId, comments.authorId))
      .where(and(eq(comments.postId, postId), eq(comments.moderationStatus, 'approved')))
      .orderBy(comments.createdAt),
  ]);

  const visible = rows.filter((r) => !blockedIds.has(r.comment.authorId));
  const commentIds = visible.map((r) => r.comment.id);
  const likeRows =
    commentIds.length > 0
      ? await db
          .select({
            commentId: commentReactions.commentId,
            userId: commentReactions.userId,
          })
          .from(commentReactions)
          .where(inArray(commentReactions.commentId, commentIds))
      : [];

  const likesCountMap = new Map<number, number>();
  const likedByMeSet = new Set<number>();
  for (const lr of likeRows) {
    likesCountMap.set(lr.commentId, (likesCountMap.get(lr.commentId) ?? 0) + 1);
    if (lr.userId === userId) likedByMeSet.add(lr.commentId);
  }

  res.json({
    comments: visible.map((r) => ({
      id: r.comment.id,
      postId: r.comment.postId,
      authorId: r.comment.authorId,
      authorName: r.authorName,
      authorHeadline: r.authorHeadline || '',
      authorAvatar: r.authorAvatar || '',
      content: r.comment.content,
      parentId: r.comment.parentId ?? null,
      likesCount: likesCountMap.get(r.comment.id) ?? 0,
      likedByMe: likedByMeSet.has(r.comment.id),
      createdAt: r.comment.createdAt.toISOString(),
    })),
  });
});

router.post('/:id/comments', requireAuth, async (req: AuthRequest, res) => {
  const postId = Number(req.params.id);
  const parsed = z
    .object({
      content: z.string().trim().min(1).max(2000),
      parentId: z.number().int().positive().nullable().optional(),
    })
    .safeParse(req.body || {});
  if (!Number.isInteger(postId) || postId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid comment payload' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Post not found' });
  }

  const [post] = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!post || post.moderationStatus === 'removed') {
    return res.status(404).json({ error: 'Post not found' });
  }

  const userId = req.dbUser!.id;
  const [created] = await db
    .insert(comments)
    .values({
      postId,
      authorId: userId,
      parentId: parsed.data.parentId ?? null,
      content: parsed.data.content,
      moderationStatus: 'approved',
    })
    .returning();

  const [prof] = await db
    .select({ headline: profiles.headline, avatarUrl: profiles.avatarUrl })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);

  await createNotification({
    userId: post.authorId,
    actorId: userId,
    type: 'post_comment',
    title: `${req.dbUser!.fullName} commented on your post`,
    body: parsed.data.content.slice(0, 100),
    linkTab: 'home',
    entityId: postId,
  });

  res.status(201).json({
    comment: {
      id: created.id,
      postId,
      authorId: userId,
      authorName: req.dbUser!.fullName,
      authorHeadline: prof?.headline || '',
      authorAvatar: prof?.avatarUrl || '',
      content: created.content,
      parentId: created.parentId ?? null,
      likesCount: 0,
      likedByMe: false,
      createdAt: created.createdAt.toISOString(),
    },
  });
});

router.post('/comments/:commentId/like', requireAuth, async (req: AuthRequest, res) => {
  const commentId = Number(req.params.commentId);
  if (!Number.isInteger(commentId) || commentId <= 0) {
    return res.status(400).json({ error: 'Invalid comment ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Comment not found' });
  }

  const [comment] = await db.select().from(comments).where(eq(comments.id, commentId)).limit(1);
  if (!comment || comment.moderationStatus === 'removed') {
    return res.status(404).json({ error: 'Comment not found' });
  }

  const userId = req.dbUser!.id;
  const [existing] = await db
    .select({ id: commentReactions.id })
    .from(commentReactions)
    .where(and(eq(commentReactions.commentId, commentId), eq(commentReactions.userId, userId)))
    .limit(1);

  let liked = false;
  if (existing) {
    await db.delete(commentReactions).where(eq(commentReactions.id, existing.id));
  } else {
    await db.insert(commentReactions).values({ commentId, userId }).onConflictDoNothing();
    liked = true;
    await createNotification({
      userId: comment.authorId,
      actorId: userId,
      type: 'comment_like',
      title: `${req.dbUser!.fullName} liked your comment`,
      body: comment.content.slice(0, 100),
      linkTab: 'home',
      entityId: comment.postId,
    });
  }

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(commentReactions)
    .where(eq(commentReactions.commentId, commentId));

  res.json({ liked, likesCount: countRow?.count ?? 0 });
});

router.delete('/comments/:commentId', requireAuth, async (req: AuthRequest, res) => {
  const commentId = Number(req.params.commentId);
  if (!Number.isInteger(commentId) || commentId <= 0) {
    return res.status(400).json({ error: 'Invalid comment ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Comment not found' });
  }

  const [comment] = await db.select().from(comments).where(eq(comments.id, commentId)).limit(1);
  if (!comment) {
    return res.status(404).json({ error: 'Comment not found' });
  }
  const isStaff = ['moderator', 'admin', 'superadmin'].includes(req.dbUser!.role);
  if (comment.authorId !== req.dbUser!.id && !isStaff) {
    return res.status(403).json({ error: 'You can only delete your own comments' });
  }

  await db.delete(comments).where(eq(comments.id, commentId));
  res.json({ deleted: true });
});

export default router;
