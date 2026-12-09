import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sql } from 'drizzle-orm';
import firebaseConfig from '../firebase-applet-config.json';
import { closePool, db, getDatabaseConnectionInfo, testDatabaseConnection } from '../src/db/index.ts';
import {
  aiDocuments,
  aiInterviewSessions,
  applicationHistory,
  blocks,
  coachMessages,
  coachThreads,
  commentReactions,
  comments,
  connections,
  conversationMembers,
  conversations,
  cvAnalyses,
  cvDocuments,
  cvVersions,
  follows,
  interviews,
  jobApplications,
  jobs,
  messages,
  notifications,
  organizationMembers,
  organizations,
  postReactions,
  posts,
  profiles,
  reports,
  savedJobs,
  savedPosts,
  talentPoolMembers,
  talentPools,
  trendingKeywords,
  users,
} from '../src/db/schema.ts';
import { isSupabaseAdminConfigured } from '../src/lib/supabase-admin.ts';
import {
  STORAGE_BUCKETS,
  buildSnapshotStorageKey,
  sanitizeStorageObjectKey,
  uploadPrivateObject,
} from '../src/server/services/supabaseStorage.ts';

interface MigrationSummary {
  mode: 'dry-run' | 'execute';
  collections: Record<string, { read: number; written: number; skipped: number }>;
  storage: { scanned: number; uploaded: number; skipped: number };
  warnings: string[];
}

function toDate(value: unknown, fallback = new Date()): Date {
  if (!value) return fallback;
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? fallback : value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? fallback : parsed;
  }
  if (typeof value === 'object' && 'seconds' in value) {
    const sec = Number((value as { seconds?: unknown }).seconds);
    if (Number.isFinite(sec)) return new Date(sec * 1000);
  }
  if (typeof value === 'object' && '_seconds' in value) {
    const sec = Number((value as { _seconds?: unknown })._seconds);
    if (Number.isFinite(sec)) return new Date(sec * 1000);
  }
  return fallback;
}

function toPosInt(value: unknown): number | null {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function normalizeRole(role: unknown): 'user' | 'moderator' | 'admin' | 'superadmin' {
  if (role === 'superadmin' || role === 'admin' || role === 'moderator') return role;
  return 'user';
}

function normalizeAccountType(
  val: unknown
): 'professional' | 'student' | 'recruiter' | 'company_admin' {
  if (val === 'student' || val === 'recruiter' || val === 'company_admin') return val;
  return 'professional';
}

function recordCount(
  summary: MigrationSummary,
  name: string,
  delta: { read?: number; written?: number; skipped?: number }
) {
  if (!summary.collections[name]) {
    summary.collections[name] = { read: 0, written: 0, skipped: 0 };
  }
  summary.collections[name].read += delta.read ?? 0;
  summary.collections[name].written += delta.written ?? 0;
  summary.collections[name].skipped += delta.skipped ?? 0;
}

async function resetSerialSequences() {
  const serialTables = [
    'users',
    'sessions',
    'profiles',
    'organizations',
    'organization_members',
    'posts',
    'post_reactions',
    'saved_posts',
    'post_analytics_events',
    'comments',
    'comment_reactions',
    'connections',
    'follows',
    'blocks',
    'trending_keywords',
    'jobs',
    'saved_jobs',
    'cv_documents',
    'cv_versions',
    'cv_analyses',
    'ai_documents',
    'coach_threads',
    'coach_messages',
    'stored_files',
    'ai_interview_sessions',
    'ai_usage_events',
    'job_applications',
    'application_history',
    'interviews',
    'talent_pools',
    'talent_pool_members',
    'conversations',
    'conversation_members',
    'messages',
    'notifications',
    'reports',
    'audit_events',
  ];

  for (const tableName of serialTables) {
    await db.execute(
      sql.raw(
        `SELECT setval(pg_get_serial_sequence('${tableName}', 'id'), COALESCE((SELECT MAX(id) FROM "${tableName}"), 1), (SELECT MAX(id) IS NOT NULL FROM "${tableName}"));`
      )
    );
  }
}

async function runMigration() {
  const args = new Set(process.argv.slice(2));
  const execute = args.has('--execute');
  const skipStorage = args.has('--skip-storage');

  const summary: MigrationSummary = {
    mode: execute ? 'execute' : 'dry-run',
    collections: {},
    storage: { scanned: 0, uploaded: 0, skipped: 0 },
    warnings: [],
  };

  console.log(
    `[ResuMind Migration] Starting in ${summary.mode.toUpperCase()} mode (skipStorage=${skipStorage})...`
  );

  if (execute) {
    const dbInfo = getDatabaseConnectionInfo();
    if (!dbInfo.configured) {
      throw new Error(
        `DATABASE_URL is not configured (${dbInfo.issues.join(' ')}). Configure .env before running --execute.`
      );
    }
    const dbHealth = await testDatabaseConnection();
    if (!dbHealth.ok) {
      throw new Error(`Unable to connect to PostgreSQL: ${dbHealth.error || 'unknown error'}`);
    }
  }

  const fbApp = getApps().length
    ? getApps()[0]
    : initializeApp({ projectId: firebaseConfig.projectId });

  const firestoreDb =
    firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
      ? getFirestore(fbApp, firebaseConfig.firestoreDatabaseId)
      : getFirestore(fbApp);

  const readCollection = async (name: string) => {
    try {
      const snap = await firestoreDb.collection(name).get();
      recordCount(summary, name, { read: snap.size });
      return snap.docs.map((d) => ({ docId: d.id, data: d.data() as Record<string, unknown> }));
    } catch (err) {
      summary.warnings.push(
        `Could not read Firestore collection "${name}": ${err instanceof Error ? err.message : String(err)}`
      );
      return [];
    }
  };

  // Lookup maps populated during migration
  const uidToPgUserId = new Map<string, number>();
  const legacyUserIdToPgUserId = new Map<number, number>();
  const orgKeyToPgId = new Map<string, number>();
  const postKeyToPgId = new Map<string, number>();
  const commentKeyToPgId = new Map<string, number>();
  const jobKeyToPgId = new Map<string, number>();
  const cvKeyToPgId = new Map<string, number>();
  const threadKeyToPgId = new Map<string, number>();
  const appKeyToPgId = new Map<string, number>();
  const poolKeyToPgId = new Map<string, number>();
  const convKeyToPgId = new Map<string, number>();

  const resolveUserId = (uidVal: unknown, numIdVal: unknown): number | null => {
    if (typeof uidVal === 'string' && uidToPgUserId.has(uidVal)) {
      return uidToPgUserId.get(uidVal)!;
    }
    const numId = toPosInt(numIdVal);
    if (numId && legacyUserIdToPgUserId.has(numId)) {
      return legacyUserIdToPgUserId.get(numId)!;
    }
    return numId;
  };

  // 1. USERS
  const fbUsers = await readCollection('users');
  for (const item of fbUsers) {
    const d = item.data;
    const uid = String(d.uid || item.docId).trim();
    const email = String(d.email || `${uid}@resumind.local`).toLowerCase().trim();
    const fullName = String(d.fullName || email.split('@')[0] || 'ResuMind Member').slice(0, 120);
    const preferredId = toPosInt(d.numericId ?? d.id);

    if (!execute) {
      const virtualId = preferredId ?? uidToPgUserId.size + 1;
      uidToPgUserId.set(uid, virtualId);
      if (preferredId) legacyUserIdToPgUserId.set(preferredId, virtualId);
      recordCount(summary, 'users', { written: 1 });
      continue;
    }

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`${users.uid} = ${uid} OR lower(${users.email}) = lower(${email})`)
      .limit(1)
      .then((r) => r[0]);

    if (existing) {
      uidToPgUserId.set(uid, existing.id);
      if (preferredId) legacyUserIdToPgUserId.set(preferredId, existing.id);
      recordCount(summary, 'users', { skipped: 1 });
      continue;
    }

    const [inserted] = await db
      .insert(users)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        uid,
        email,
        fullName,
        role: normalizeRole(d.role),
        accountType: normalizeAccountType(d.accountType),
        status: d.status === 'suspended' ? 'suspended' : 'active',
        mfaEnabled: Boolean(d.mfaEnabled),
        emailVerified: d.emailVerified !== false,
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: users.id });

    if (inserted) {
      uidToPgUserId.set(uid, inserted.id);
      if (preferredId) legacyUserIdToPgUserId.set(preferredId, inserted.id);
      recordCount(summary, 'users', { written: 1 });
    } else {
      recordCount(summary, 'users', { skipped: 1 });
    }
  }

  // 2. PROFILES
  const fbProfiles = await readCollection('profiles');
  for (const item of fbProfiles) {
    const d = item.data;
    const userId = resolveUserId(d.uid || item.docId, d.userId ?? d.id);
    if (!userId) {
      recordCount(summary, 'profiles', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'profiles', { written: 1 });
      continue;
    }
    await db
      .insert(profiles)
      .values({
        userId,
        headline: String(d.headline || 'Professional on ResuMind').slice(0, 220),
        about: String(d.about || ''),
        location: String(d.location || 'Mbabane'),
        country: String(d.country || 'Eswatini'),
        currentPosition: String(d.currentPosition || ''),
        avatarUrl: String(d.avatarUrl || ''),
        coverUrl: String(d.coverUrl || ''),
        website: String(d.website || ''),
        linkedinUrl: String(d.linkedinUrl || ''),
        githubUrl: String(d.githubUrl || ''),
        contactEmail: String(d.contactEmail || ''),
        visibility:
          d.visibility === 'connections' || d.visibility === 'private' ? d.visibility : 'public',
        showEmail: Boolean(d.showEmail),
        openToWork: d.openToWork !== false,
        readReceiptsEnabled: d.readReceiptsEnabled !== false,
        experiences: Array.isArray(d.experiences) ? d.experiences : [],
        education: Array.isArray(d.education) ? d.education : [],
        skills: Array.isArray(d.skills) ? d.skills.map(String) : [],
        certificates: Array.isArray(d.certificates) ? d.certificates : [],
        projects: Array.isArray(d.projects) ? d.projects : [],
        achievements: Array.isArray(d.achievements) ? d.achievements.map(String) : [],
        languages: Array.isArray(d.languages) ? d.languages.map(String) : [],
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'profiles', { written: 1 });
  }

  // 3. ORGANIZATIONS & MEMBERS
  const fbOrgs = await readCollection('organizations');
  for (const item of fbOrgs) {
    const d = item.data;
    const creatorId = resolveUserId(d.createdByUid, d.createdById);
    if (!creatorId) {
      recordCount(summary, 'organizations', { skipped: 1 });
      continue;
    }
    const preferredId = toPosInt(d.id ?? item.docId);
    const slug = String(d.slug || `org-${preferredId || item.docId}`).toLowerCase();

    if (!execute) {
      const virtualId = preferredId ?? orgKeyToPgId.size + 1;
      orgKeyToPgId.set(item.docId, virtualId);
      if (preferredId) orgKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'organizations', { written: 1 });
      continue;
    }

    const existing = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(sql`${organizations.slug} = ${slug}${preferredId ? sql` OR ${organizations.id} = ${preferredId}` : sql``}`)
      .limit(1)
      .then((r) => r[0]);

    if (existing) {
      orgKeyToPgId.set(item.docId, existing.id);
      if (preferredId) orgKeyToPgId.set(String(preferredId), existing.id);
      recordCount(summary, 'organizations', { skipped: 1 });
      continue;
    }

    const [inserted] = await db
      .insert(organizations)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        name: String(d.name || 'Organization').slice(0, 140),
        slug,
        industry: String(d.industry || 'Technology'),
        location: String(d.location || 'Mbabane'),
        country: String(d.country || 'Eswatini'),
        website: String(d.website || ''),
        description: String(d.description || ''),
        logoUrl: String(d.logoUrl || ''),
        coverUrl: String(d.coverUrl || ''),
        size: String(d.size || '11-50 employees'),
        verified: Boolean(d.verified),
        verificationStatus:
          d.verificationStatus === 'verified' || d.verificationStatus === 'rejected'
            ? d.verificationStatus
            : 'pending',
        status: d.status === 'suspended' ? 'suspended' : 'active',
        createdById: creatorId,
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: organizations.id });

    if (inserted) {
      orgKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) orgKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'organizations', { written: 1 });
    } else {
      recordCount(summary, 'organizations', { skipped: 1 });
    }
  }

  const fbOrgMembers = await readCollection('orgMembers');
  for (const item of fbOrgMembers) {
    const d = item.data;
    const orgId =
      orgKeyToPgId.get(String(d.organizationDocId || '')) ||
      orgKeyToPgId.get(String(d.organizationId || '')) ||
      toPosInt(d.organizationId);
    const userId = resolveUserId(d.uid, d.userId);
    if (!orgId || !userId) {
      recordCount(summary, 'orgMembers', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'orgMembers', { written: 1 });
      continue;
    }
    const validRole = ['owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer', 'viewer'].includes(
      String(d.role)
    )
      ? String(d.role)
      : 'recruiter';
    const validStatus = ['active', 'invited', 'suspended', 'removed'].includes(String(d.status))
      ? String(d.status)
      : 'active';
    await db
      .insert(organizationMembers)
      .values({
        organizationId: orgId,
        userId,
        role: validRole,
        status: validStatus,
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'orgMembers', { written: 1 });
  }

  // 4. CONNECTIONS, FOLLOWS, BLOCKS, TRENDING KEYWORDS
  const fbConnections = await readCollection('connections');
  for (const item of fbConnections) {
    const d = item.data;
    const requesterId = resolveUserId(d.requesterUid, d.requesterId);
    const recipientId = resolveUserId(d.recipientUid, d.recipientId);
    if (!requesterId || !recipientId || requesterId === recipientId) {
      recordCount(summary, 'connections', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'connections', { written: 1 });
      continue;
    }
    await db
      .insert(connections)
      .values({
        requesterId,
        recipientId,
        status: d.status === 'accepted' || d.status === 'rejected' ? d.status : 'pending',
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'connections', { written: 1 });
  }

  const fbFollows = await readCollection('follows');
  for (const item of fbFollows) {
    const d = item.data;
    const followerId = resolveUserId(d.followerUid, d.followerId);
    const followingId = resolveUserId(d.followingUid, d.followingId);
    if (!followerId || !followingId || followerId === followingId) {
      recordCount(summary, 'follows', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'follows', { written: 1 });
      continue;
    }
    await db
      .insert(follows)
      .values({ followerId, followingId, createdAt: toDate(d.createdAt) })
      .onConflictDoNothing();
    recordCount(summary, 'follows', { written: 1 });
  }

  const fbBlocks = await readCollection('blocks');
  for (const item of fbBlocks) {
    const d = item.data;
    const blockerId = resolveUserId(d.blockerUid, d.blockerId);
    const blockedId = resolveUserId(d.blockedUid, d.blockedId);
    if (!blockerId || !blockedId || blockerId === blockedId) {
      recordCount(summary, 'blocks', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'blocks', { written: 1 });
      continue;
    }
    await db
      .insert(blocks)
      .values({
        blockerId,
        blockedId,
        reason: typeof d.reason === 'string' ? d.reason : null,
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'blocks', { written: 1 });
  }

  const fbKeywords = await readCollection('trendingKeywords');
  for (const item of fbKeywords) {
    const d = item.data;
    const keyword = String(d.keyword || '').trim();
    if (keyword.length < 2) {
      recordCount(summary, 'trendingKeywords', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'trendingKeywords', { written: 1 });
      continue;
    }
    await db
      .insert(trendingKeywords)
      .values({
        keyword: keyword.slice(0, 80),
        category: String(d.category || 'search').slice(0, 40),
        count: Math.max(1, Number(d.count || 1)),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'trendingKeywords', { written: 1 });
  }

  // 5. POSTS, REACTIONS, SAVED POSTS, COMMENTS, COMMENT REACTIONS
  const fbPosts = await readCollection('posts');
  // Sort so original posts come before reposts when possible
  fbPosts.sort((a, b) => (a.data.repostOfId ? 1 : 0) - (b.data.repostOfId ? 1 : 0));
  for (const item of fbPosts) {
    const d = item.data;
    const authorId = resolveUserId(d.authorUid, d.authorId);
    if (!authorId) {
      recordCount(summary, 'posts', { skipped: 1 });
      continue;
    }
    const preferredId = toPosInt(d.id ?? item.docId);
    const orgId =
      (d.organizationId
        ? orgKeyToPgId.get(String(d.organizationId)) || toPosInt(d.organizationId)
        : null) ?? null;

    const videoUrl = typeof d.videoUrl === 'string' ? d.videoUrl : null;
    const videoStorageKey =
      typeof d.videoStorageKey === 'string'
        ? d.videoStorageKey
        : videoUrl && videoUrl.includes('/api/feed/media/video/')
          ? sanitizeStorageObjectKey(videoUrl.split('/api/feed/media/video/')[1] || '')
          : null;

    if (!execute) {
      const virtualId = preferredId ?? postKeyToPgId.size + 1;
      postKeyToPgId.set(item.docId, virtualId);
      if (preferredId) postKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'posts', { written: 1 });
      continue;
    }

    const repostOfId = d.repostOfId
      ? postKeyToPgId.get(String(d.repostOfId)) ?? null
      : null;

    const [inserted] = await db
      .insert(posts)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        authorId,
        organizationId: orgId,
        content: String(d.content || '').slice(0, 5000) || '(No content)',
        imageUrl: typeof d.imageUrl === 'string' ? d.imageUrl : null,
        imageStorageKey: typeof d.imageStorageKey === 'string' ? d.imageStorageKey : null,
        videoUrl,
        videoStorageKey,
        videoDurationSeconds: toPosInt(d.videoDurationSeconds),
        topic: String(d.topic || 'Career Growth').slice(0, 80),
        postType: ['update', 'achievement', 'article', 'repost'].includes(String(d.postType))
          ? String(d.postType)
          : 'update',
        repostOfId,
        visibility: d.visibility === 'connections' ? 'connections' : 'public',
        moderationStatus:
          d.moderationStatus === 'flagged' || d.moderationStatus === 'removed'
            ? d.moderationStatus
            : 'approved',
        viewsCount: Math.max(0, Number(d.viewsCount || 0)),
        clicksCount: Math.max(0, Number(d.clicksCount || 0)),
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: posts.id });

    if (inserted) {
      postKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) postKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'posts', { written: 1 });
    } else if (preferredId) {
      postKeyToPgId.set(item.docId, preferredId);
      postKeyToPgId.set(String(preferredId), preferredId);
      recordCount(summary, 'posts', { skipped: 1 });
    }
  }

  const fbPostReactions = await readCollection('postReactions');
  for (const item of fbPostReactions) {
    const d = item.data;
    const postId =
      postKeyToPgId.get(String(d.postDocId || '')) ||
      postKeyToPgId.get(String(d.postId || '')) ||
      toPosInt(d.postId);
    const userId = resolveUserId(d.uid, d.userId);
    if (!postId || !userId) {
      recordCount(summary, 'postReactions', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'postReactions', { written: 1 });
      continue;
    }
    const validType = [
      'like',
      'love',
      'celebrate',
      'support',
      'insightful',
      'funny',
      'dislike',
      'hate',
    ].includes(String(d.type))
      ? String(d.type)
      : 'like';
    await db
      .insert(postReactions)
      .values({ postId, userId, type: validType, createdAt: toDate(d.createdAt) })
      .onConflictDoNothing();
    recordCount(summary, 'postReactions', { written: 1 });
  }

  const fbSavedPosts = await readCollection('savedPosts');
  for (const item of fbSavedPosts) {
    const d = item.data;
    const postId =
      postKeyToPgId.get(String(d.postDocId || '')) ||
      postKeyToPgId.get(String(d.postId || '')) ||
      toPosInt(d.postId);
    const userId = resolveUserId(d.uid, d.userId);
    if (!postId || !userId) {
      recordCount(summary, 'savedPosts', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'savedPosts', { written: 1 });
      continue;
    }
    await db
      .insert(savedPosts)
      .values({ postId, userId, createdAt: toDate(d.createdAt) })
      .onConflictDoNothing();
    recordCount(summary, 'savedPosts', { written: 1 });
  }

  const fbComments = await readCollection('comments');
  fbComments.sort((a, b) => (a.data.parentId ? 1 : 0) - (b.data.parentId ? 1 : 0));
  for (const item of fbComments) {
    const d = item.data;
    const postId =
      postKeyToPgId.get(String(d.postDocId || '')) ||
      postKeyToPgId.get(String(d.postId || '')) ||
      toPosInt(d.postId);
    const authorId = resolveUserId(d.authorUid, d.authorId);
    if (!postId || !authorId) {
      recordCount(summary, 'comments', { skipped: 1 });
      continue;
    }
    const preferredId = toPosInt(d.id ?? item.docId);
    if (!execute) {
      const virtualId = preferredId ?? commentKeyToPgId.size + 1;
      commentKeyToPgId.set(item.docId, virtualId);
      if (preferredId) commentKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'comments', { written: 1 });
      continue;
    }
    const parentId = d.parentId ? commentKeyToPgId.get(String(d.parentId)) ?? null : null;
    const [inserted] = await db
      .insert(comments)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        postId,
        authorId,
        parentId,
        content: String(d.content || '').slice(0, 2000),
        moderationStatus:
          d.moderationStatus === 'flagged' || d.moderationStatus === 'removed'
            ? d.moderationStatus
            : 'approved',
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: comments.id });
    if (inserted) {
      commentKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) commentKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'comments', { written: 1 });
    } else if (preferredId) {
      commentKeyToPgId.set(item.docId, preferredId);
      recordCount(summary, 'comments', { skipped: 1 });
    }
  }

  const fbCommentReactions = await readCollection('commentReactions');
  for (const item of fbCommentReactions) {
    const d = item.data;
    const commentId =
      commentKeyToPgId.get(String(d.commentDocId || '')) ||
      commentKeyToPgId.get(String(d.commentId || '')) ||
      toPosInt(d.commentId);
    const userId = resolveUserId(d.uid, d.userId);
    if (!commentId || !userId) {
      recordCount(summary, 'commentReactions', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'commentReactions', { written: 1 });
      continue;
    }
    await db
      .insert(commentReactions)
      .values({ commentId, userId, createdAt: toDate(d.createdAt) })
      .onConflictDoNothing();
    recordCount(summary, 'commentReactions', { written: 1 });
  }

  // 6. JOBS & SAVED JOBS
  const fbJobs = await readCollection('jobs');
  for (const item of fbJobs) {
    const d = item.data;
    const organizationId =
      orgKeyToPgId.get(String(d.organizationDocId || '')) ||
      orgKeyToPgId.get(String(d.organizationId || '')) ||
      toPosInt(d.organizationId);
    if (!organizationId) {
      recordCount(summary, 'jobs', { skipped: 1 });
      continue;
    }
    const postedById = resolveUserId(d.postedByUid, d.postedById);
    const preferredId = toPosInt(d.id ?? item.docId);
    if (!execute) {
      const virtualId = preferredId ?? jobKeyToPgId.size + 1;
      jobKeyToPgId.set(item.docId, virtualId);
      if (preferredId) jobKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'jobs', { written: 1 });
      continue;
    }
    const [inserted] = await db
      .insert(jobs)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        organizationId,
        postedById,
        title: String(d.title || 'Open Role').slice(0, 160),
        department: String(d.department || 'General'),
        description: String(d.description || ''),
        requirements: String(d.requirements || ''),
        location: String(d.location || 'Mbabane'),
        country: String(d.country || 'Eswatini'),
        workArrangement: ['remote', 'hybrid', 'onsite'].includes(String(d.workArrangement))
          ? String(d.workArrangement)
          : 'hybrid',
        employmentType: ['full-time', 'part-time', 'contract', 'internship'].includes(
          String(d.employmentType)
        )
          ? String(d.employmentType)
          : 'full-time',
        experienceLevel: ['entry', 'mid', 'senior', 'executive'].includes(String(d.experienceLevel))
          ? String(d.experienceLevel)
          : 'mid',
        salaryRange: String(d.salaryRange || ''),
        status: ['draft', 'published', 'paused', 'closed', 'archived', 'moderated'].includes(
          String(d.status)
        )
          ? String(d.status)
          : 'published',
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: jobs.id });
    if (inserted) {
      jobKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) jobKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'jobs', { written: 1 });
    } else if (preferredId) {
      jobKeyToPgId.set(item.docId, preferredId);
      recordCount(summary, 'jobs', { skipped: 1 });
    }
  }

  const fbSavedJobs = await readCollection('savedJobs');
  for (const item of fbSavedJobs) {
    const d = item.data;
    const jobId =
      jobKeyToPgId.get(String(d.jobDocId || '')) ||
      jobKeyToPgId.get(String(d.jobId || '')) ||
      toPosInt(d.jobId);
    const userId = resolveUserId(d.uid, d.userId);
    if (!jobId || !userId) {
      recordCount(summary, 'savedJobs', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'savedJobs', { written: 1 });
      continue;
    }
    await db
      .insert(savedJobs)
      .values({ jobId, userId, createdAt: toDate(d.createdAt) })
      .onConflictDoNothing();
    recordCount(summary, 'savedJobs', { written: 1 });
  }

  // 7. CV VAULT, VERSIONS, ANALYSES, AI DOCS, COACH, AI INTERVIEWS
  const fbCvs = await readCollection('cvDocuments');
  for (const item of fbCvs) {
    const d = item.data;
    const userId = resolveUserId(d.ownerUid, d.userId);
    if (!userId) {
      recordCount(summary, 'cvDocuments', { skipped: 1 });
      continue;
    }
    const preferredId = toPosInt(d.id ?? item.docId);
    if (!execute) {
      const virtualId = preferredId ?? cvKeyToPgId.size + 1;
      cvKeyToPgId.set(item.docId, virtualId);
      if (preferredId) cvKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'cvDocuments', { written: 1 });
      continue;
    }
    const [inserted] = await db
      .insert(cvDocuments)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        userId,
        title: String(d.title || d.fileName || 'CV Document').slice(0, 160),
        fileName: String(d.fileName || 'resume.txt'),
        mimeType: String(d.mimeType || 'text/plain'),
        fileSize: Math.max(0, Number(d.fileSize || 0)),
        storageBucket: STORAGE_BUCKETS.CVS,
        storageKey: String(d.storageKey || ''),
        extractedText: String(d.extractedText || ''),
        isPrimary: Boolean(d.isPrimary),
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: cvDocuments.id });
    if (inserted) {
      cvKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) cvKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'cvDocuments', { written: 1 });
    } else if (preferredId) {
      cvKeyToPgId.set(item.docId, preferredId);
      recordCount(summary, 'cvDocuments', { skipped: 1 });
    }
  }

  const fbCvVersions = await readCollection('cvVersions');
  for (const item of fbCvVersions) {
    const d = item.data;
    const userId = resolveUserId(d.ownerUid, d.userId);
    if (!userId) {
      recordCount(summary, 'cvVersions', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'cvVersions', { written: 1 });
      continue;
    }
    await db
      .insert(cvVersions)
      .values({
        ...(toPosInt(d.id ?? item.docId) ? { id: toPosInt(d.id ?? item.docId)! } : {}),
        userId,
        title: String(d.title || 'Untitled CV').slice(0, 160),
        template: ['executive', 'modern', 'civic'].includes(String(d.template))
          ? String(d.template)
          : 'executive',
        data: (d.data && typeof d.data === 'object' ? d.data : {}) as typeof cvVersions.$inferInsert.data,
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'cvVersions', { written: 1 });
  }

  const fbCvAnalyses = await readCollection('cvAnalyses');
  for (const item of fbCvAnalyses) {
    const d = item.data;
    const userId = resolveUserId(d.ownerUid, d.userId);
    if (!userId) {
      recordCount(summary, 'cvAnalyses', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'cvAnalyses', { written: 1 });
      continue;
    }
    await db
      .insert(cvAnalyses)
      .values({
        userId,
        cvDocumentId: d.cvDocumentId ? cvKeyToPgId.get(String(d.cvDocumentId)) ?? null : null,
        jobId: d.jobId ? jobKeyToPgId.get(String(d.jobId)) ?? null : null,
        matchScore: Math.min(100, Math.max(0, Number(d.matchScore || 0))),
        targetJobTitle: String(d.targetJobTitle || ''),
        jobDescription: String(d.jobDescription || ''),
        summary: String(d.summary || ''),
        strengths: Array.isArray(d.strengths) ? d.strengths.map(String) : [],
        weaknesses: Array.isArray(d.weaknesses) ? d.weaknesses.map(String) : [],
        recommendations: Array.isArray(d.recommendations) ? d.recommendations.map(String) : [],
        tailoredBullets: Array.isArray(d.tailoredBullets) ? d.tailoredBullets.map(String) : [],
        matchNotes: String(d.matchNotes || ''),
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'cvAnalyses', { written: 1 });
  }

  const fbAiDocs = await readCollection('aiDocuments');
  for (const item of fbAiDocs) {
    const d = item.data;
    const userId = resolveUserId(d.ownerUid, d.userId);
    if (!userId) {
      recordCount(summary, 'aiDocuments', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'aiDocuments', { written: 1 });
      continue;
    }
    await db
      .insert(aiDocuments)
      .values({
        userId,
        docType: ['cover_letter', 'career_guidance', 'bio', 'document'].includes(String(d.docType))
          ? String(d.docType)
          : 'cover_letter',
        title: String(d.title || 'AI Career Document'),
        targetRole: String(d.targetRole || ''),
        content: String(d.content || ''),
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'aiDocuments', { written: 1 });
  }

  const fbThreads = await readCollection('coachThreads');
  for (const item of fbThreads) {
    const d = item.data;
    const userId = resolveUserId(d.ownerUid, d.userId);
    if (!userId) {
      recordCount(summary, 'coachThreads', { skipped: 1 });
      continue;
    }
    const preferredId = toPosInt(d.id ?? item.docId);
    if (!execute) {
      const virtualId = preferredId ?? threadKeyToPgId.size + 1;
      threadKeyToPgId.set(item.docId, virtualId);
      if (preferredId) threadKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'coachThreads', { written: 1 });
      continue;
    }
    const [inserted] = await db
      .insert(coachThreads)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        userId,
        title: String(d.title || 'Career Coaching Session'),
        focusArea: String(d.focusArea || 'CV & Positioning'),
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: coachThreads.id });
    if (inserted) {
      threadKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) threadKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'coachThreads', { written: 1 });
    } else if (preferredId) {
      threadKeyToPgId.set(item.docId, preferredId);
      recordCount(summary, 'coachThreads', { skipped: 1 });
    }
  }

  const fbCoachMsgs = await readCollection('coachMessages');
  for (const item of fbCoachMsgs) {
    const d = item.data;
    const threadId =
      threadKeyToPgId.get(String(d.threadDocId || '')) ||
      threadKeyToPgId.get(String(d.threadId || '')) ||
      toPosInt(d.threadId);
    const userId = resolveUserId(d.ownerUid, d.userId);
    if (!threadId || !userId) {
      recordCount(summary, 'coachMessages', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'coachMessages', { written: 1 });
      continue;
    }
    await db
      .insert(coachMessages)
      .values({
        threadId,
        userId,
        role: d.role === 'assistant' ? 'assistant' : 'user',
        text: String(d.text || ''),
        actionSteps: Array.isArray(d.actionSteps) ? d.actionSteps : [],
        suggestedPrompts: Array.isArray(d.suggestedPrompts) ? d.suggestedPrompts.map(String) : [],
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'coachMessages', { written: 1 });
  }

  const fbAiSessions = await readCollection('aiInterviewSessions');
  for (const item of fbAiSessions) {
    const d = item.data;
    const userId = resolveUserId(d.ownerUid, d.userId);
    if (!userId) {
      recordCount(summary, 'aiInterviewSessions', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'aiInterviewSessions', { written: 1 });
      continue;
    }
    await db
      .insert(aiInterviewSessions)
      .values({
        userId,
        targetRole: String(d.targetRole || 'Candidate'),
        experienceLevel: String(d.experienceLevel || 'mid'),
        questions: Array.isArray(d.questions) ? d.questions : [],
        overallFeedback: String(d.overallFeedback || ''),
        status: d.status === 'completed' ? 'completed' : 'active',
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'aiInterviewSessions', { written: 1 });
  }

  // 8. JOB APPLICATIONS + SNAPSHOT + HISTORY + INTERVIEWS + TALENT POOLS
  const fbApps = await readCollection('jobApplications');
  for (const item of fbApps) {
    const d = item.data;
    const jobId =
      jobKeyToPgId.get(String(d.jobDocId || '')) ||
      jobKeyToPgId.get(String(d.jobId || '')) ||
      toPosInt(d.jobId);
    const applicantId = resolveUserId(d.applicantUid, d.applicantId);
    if (!jobId || !applicantId) {
      recordCount(summary, 'jobApplications', { skipped: 1 });
      continue;
    }
    const preferredId = toPosInt(d.id ?? item.docId);
    const cvDocId = d.cvDocumentId ? cvKeyToPgId.get(String(d.cvDocumentId)) ?? null : null;
    const cvSnap = (d.cvDocument && typeof d.cvDocument === 'object' ? d.cvDocument : {}) as Record<
      string,
      unknown
    >;

    if (!execute) {
      const virtualId = preferredId ?? appKeyToPgId.size + 1;
      appKeyToPgId.set(item.docId, virtualId);
      if (preferredId) appKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'jobApplications', { written: 1 });
      continue;
    }

    const validStage = [
      'submitted',
      'screening',
      'shortlisted',
      'interview',
      'offer',
      'hired',
      'rejected',
      'withdrawn',
    ].includes(String(d.stage))
      ? String(d.stage)
      : 'submitted';

    const [inserted] = await db
      .insert(jobApplications)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        jobId,
        applicantId,
        cvDocumentId: cvDocId,
        cvTitle:
          typeof d.cvTitle === 'string'
            ? d.cvTitle
            : typeof cvSnap.title === 'string'
              ? cvSnap.title
              : null,
        cvFileName:
          typeof d.cvFileName === 'string'
            ? d.cvFileName
            : typeof cvSnap.fileName === 'string'
              ? cvSnap.fileName
              : null,
        cvMimeType:
          typeof d.cvMimeType === 'string'
            ? d.cvMimeType
            : typeof cvSnap.mimeType === 'string'
              ? cvSnap.mimeType
              : null,
        cvStorageKey: typeof d.cvStorageKey === 'string' ? d.cvStorageKey : null,
        cvExtractedText:
          typeof d.cvExtractedText === 'string'
            ? d.cvExtractedText
            : typeof cvSnap.extractedText === 'string'
              ? cvSnap.extractedText
              : null,
        coverLetter: String(d.coverLetter || ''),
        stage: validStage,
        employerNotes: String(d.employerNotes || ''),
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: jobApplications.id });

    if (inserted) {
      appKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) appKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'jobApplications', { written: 1 });

      if (Array.isArray(d.history)) {
        for (const h of d.history) {
          if (!h || typeof h !== 'object') continue;
          const entry = h as Record<string, unknown>;
          await db
            .insert(applicationHistory)
            .values({
              applicationId: inserted.id,
              fromStage: String(entry.fromStage || ''),
              toStage: String(entry.toStage || validStage),
              note: String(entry.note || ''),
              createdAt: toDate(entry.createdAt),
            })
            .onConflictDoNothing();
        }
      }
    } else if (preferredId) {
      appKeyToPgId.set(item.docId, preferredId);
      recordCount(summary, 'jobApplications', { skipped: 1 });
    }
  }

  const fbInterviews = await readCollection('interviews');
  for (const item of fbInterviews) {
    const d = item.data;
    const organizationId =
      orgKeyToPgId.get(String(d.organizationDocId || '')) ||
      orgKeyToPgId.get(String(d.organizationId || '')) ||
      toPosInt(d.organizationId);
    const applicationId =
      appKeyToPgId.get(String(d.applicationDocId || '')) ||
      appKeyToPgId.get(String(d.applicationId || '')) ||
      toPosInt(d.applicationId);
    if (!organizationId || !applicationId) {
      recordCount(summary, 'interviews', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'interviews', { written: 1 });
      continue;
    }
    await db
      .insert(interviews)
      .values({
        ...(toPosInt(d.id ?? item.docId) ? { id: toPosInt(d.id ?? item.docId)! } : {}),
        organizationId,
        applicationId,
        scheduledById: resolveUserId(d.scheduledByUid, d.scheduledById),
        interviewType: ['video', 'in_person', 'phone'].includes(String(d.interviewType))
          ? String(d.interviewType)
          : 'video',
        scheduledAt: toDate(d.scheduledAt),
        locationOrLink: String(d.locationOrLink || ''),
        notes: String(d.notes || ''),
        status: ['scheduled', 'completed', 'cancelled'].includes(String(d.status))
          ? String(d.status)
          : 'scheduled',
        feedback: String(d.feedback || ''),
        outcome: ['pending', 'pass', 'hold', 'reject'].includes(String(d.outcome))
          ? String(d.outcome)
          : 'pending',
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'interviews', { written: 1 });
  }

  const fbPools = await readCollection('talentPools');
  for (const item of fbPools) {
    const d = item.data;
    const organizationId =
      orgKeyToPgId.get(String(d.organizationDocId || '')) ||
      orgKeyToPgId.get(String(d.organizationId || '')) ||
      toPosInt(d.organizationId);
    if (!organizationId) {
      recordCount(summary, 'talentPools', { skipped: 1 });
      continue;
    }
    const preferredId = toPosInt(d.id ?? item.docId);
    if (!execute) {
      const virtualId = preferredId ?? poolKeyToPgId.size + 1;
      poolKeyToPgId.set(item.docId, virtualId);
      if (preferredId) poolKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'talentPools', { written: 1 });
      continue;
    }
    const [inserted] = await db
      .insert(talentPools)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        organizationId,
        name: String(d.name || 'Talent Pool'),
        description: String(d.description || ''),
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing()
      .returning({ id: talentPools.id });
    if (inserted) {
      poolKeyToPgId.set(item.docId, inserted.id);
      if (preferredId) poolKeyToPgId.set(String(preferredId), inserted.id);
      recordCount(summary, 'talentPools', { written: 1 });
    } else if (preferredId) {
      poolKeyToPgId.set(item.docId, preferredId);
      recordCount(summary, 'talentPools', { skipped: 1 });
    }
  }

  const fbPoolMembers = await readCollection('talentPoolMembers');
  for (const item of fbPoolMembers) {
    const d = item.data;
    const poolId =
      poolKeyToPgId.get(String(d.poolDocId || '')) ||
      poolKeyToPgId.get(String(d.poolId || '')) ||
      toPosInt(d.poolId);
    const userId = resolveUserId(d.userUid, d.userId);
    if (!poolId || !userId) {
      recordCount(summary, 'talentPoolMembers', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'talentPoolMembers', { written: 1 });
      continue;
    }
    await db
      .insert(talentPoolMembers)
      .values({
        poolId,
        userId,
        notes: String(d.notes || ''),
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'talentPoolMembers', { written: 1 });
  }

  // 9. CONVERSATIONS, MESSAGES, NOTIFICATIONS, REPORTS
  const fbConvs = await readCollection('conversations');
  for (const item of fbConvs) {
    const d = item.data;
    const preferredId = toPosInt(d.id ?? item.docId);
    if (!execute) {
      const virtualId = preferredId ?? convKeyToPgId.size + 1;
      convKeyToPgId.set(item.docId, virtualId);
      if (preferredId) convKeyToPgId.set(String(preferredId), virtualId);
      recordCount(summary, 'conversations', { written: 1 });
      continue;
    }
    const [inserted] = await db
      .insert(conversations)
      .values({
        ...(preferredId ? { id: preferredId } : {}),
        isRequest: Boolean(d.isRequest),
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: conversations.id });

    const convId = inserted?.id ?? preferredId;
    if (!convId) {
      recordCount(summary, 'conversations', { skipped: 1 });
      continue;
    }
    convKeyToPgId.set(item.docId, convId);
    if (preferredId) convKeyToPgId.set(String(preferredId), convId);

    const participantUids = Array.isArray(d.participantUids) ? d.participantUids.map(String) : [];
    const participantIds = Array.isArray(d.participantIds) ? d.participantIds : [];
    const acceptedSet = new Set(
      Array.isArray(d.acceptedByUids) ? d.acceptedByUids.map(String) : participantUids
    );
    const readBy =
      d.readBy && typeof d.readBy === 'object' ? (d.readBy as Record<string, unknown>) : {};

    for (let i = 0; i < Math.max(participantUids.length, participantIds.length); i++) {
      const pUid = participantUids[i];
      const userId = resolveUserId(pUid, participantIds[i]);
      if (!userId) continue;
      await db
        .insert(conversationMembers)
        .values({
          conversationId: convId,
          userId,
          accepted: pUid ? acceptedSet.has(pUid) : true,
          lastReadAt: pUid && readBy[pUid] ? toDate(readBy[pUid]) : toDate(d.createdAt),
          createdAt: toDate(d.createdAt),
        })
        .onConflictDoNothing();
    }
    recordCount(summary, 'conversations', { written: inserted ? 1 : 0, skipped: inserted ? 0 : 1 });
  }

  const fbMessages = await readCollection('messages');
  for (const item of fbMessages) {
    const d = item.data;
    const conversationId =
      convKeyToPgId.get(String(d.conversationDocId || '')) ||
      convKeyToPgId.get(String(d.conversationId || '')) ||
      toPosInt(d.conversationId);
    const senderId = resolveUserId(d.senderUid, d.senderId);
    if (!conversationId || !senderId) {
      recordCount(summary, 'messages', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'messages', { written: 1 });
      continue;
    }
    await db
      .insert(messages)
      .values({
        ...(toPosInt(d.id ?? item.docId) ? { id: toPosInt(d.id ?? item.docId)! } : {}),
        conversationId,
        senderId,
        content: String(d.content || '').slice(0, 4000),
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'messages', { written: 1 });
  }

  const fbNotifs = await readCollection('notifications');
  for (const item of fbNotifs) {
    const d = item.data;
    const userId = resolveUserId(d.recipientUid, d.userId);
    if (!userId) {
      recordCount(summary, 'notifications', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'notifications', { written: 1 });
      continue;
    }
    await db
      .insert(notifications)
      .values({
        ...(toPosInt(d.id ?? item.docId) ? { id: toPosInt(d.id ?? item.docId)! } : {}),
        userId,
        actorId: resolveUserId(d.actorUid, d.actorId),
        type: String(d.type || 'system'),
        title: String(d.title || 'Notification'),
        body: String(d.body || ''),
        linkTab: String(d.linkTab || 'home'),
        entityId: toPosInt(d.entityId),
        read: Boolean(d.read),
        createdAt: toDate(d.createdAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'notifications', { written: 1 });
  }

  const fbReports = await readCollection('reports');
  for (const item of fbReports) {
    const d = item.data;
    const reporterId = resolveUserId(d.reporterUid, d.reporterId);
    if (!reporterId) {
      recordCount(summary, 'reports', { skipped: 1 });
      continue;
    }
    if (!execute) {
      recordCount(summary, 'reports', { written: 1 });
      continue;
    }
    const targetType = ['post', 'comment', 'user', 'job', 'organization', 'message'].includes(
      String(d.targetType)
    )
      ? String(d.targetType)
      : 'post';
    await db
      .insert(reports)
      .values({
        ...(toPosInt(d.id ?? item.docId) ? { id: toPosInt(d.id ?? item.docId)! } : {}),
        reporterId,
        targetType,
        targetId: Math.max(1, Number(d.targetId || 1)),
        reason: String(d.reason || 'Reported content'),
        details: String(d.details || ''),
        status:
          d.status === 'resolved' || d.status === 'dismissed' ? d.status : 'open',
        resolutionNotes: String(d.resolutionNotes || ''),
        createdAt: toDate(d.createdAt),
        updatedAt: toDate(d.updatedAt),
      })
      .onConflictDoNothing();
    recordCount(summary, 'reports', { written: 1 });
  }

  // 10. MIGRATE LOCAL DISK UPLOADS -> PRIVATE SUPABASE STORAGE BUCKETS
  if (!skipStorage) {
    const localRoots: Array<{ dir: string; bucket: (typeof STORAGE_BUCKETS)[keyof typeof STORAGE_BUCKETS]; mime: string }> = [
      { dir: path.resolve(process.cwd(), 'uploads', 'cvs'), bucket: STORAGE_BUCKETS.CVS, mime: 'application/pdf' },
      { dir: path.resolve(process.cwd(), 'uploads', 'videos'), bucket: STORAGE_BUCKETS.POST_VIDEOS, mime: 'video/mp4' },
      { dir: path.resolve(process.cwd(), 'uploads', 'images'), bucket: STORAGE_BUCKETS.MEDIA_IMAGES, mime: 'image/jpeg' },
    ];

    const walk = (root: string, relBase = ''): Array<{ fullPath: string; relKey: string }> => {
      if (!fs.existsSync(root)) return [];
      const results: Array<{ fullPath: string; relKey: string }> = [];
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const nextRel = relBase ? `${relBase}/${entry.name}` : entry.name;
        const fullPath = path.join(root, entry.name);
        if (entry.isDirectory()) {
          results.push(...walk(fullPath, nextRel));
        } else if (entry.isFile()) {
          results.push({ fullPath, relKey: nextRel });
        }
      }
      return results;
    };

    for (const root of localRoots) {
      for (const fileEntry of walk(root.dir)) {
        summary.storage.scanned += 1;
        const safeKey = sanitizeStorageObjectKey(fileEntry.relKey);
        if (!safeKey || !execute || !isSupabaseAdminConfigured()) {
          summary.storage.skipped += 1;
          continue;
        }
        const buf = await fs.promises.readFile(fileEntry.fullPath);
        await uploadPrivateObject({
          bucket: root.bucket,
          storageKey: safeKey,
          buffer: buf,
          mimeType: root.mime,
        });
        summary.storage.uploaded += 1;
      }
    }

    // Backfill snapshot key if job_applications has a CV document with storageKey but no cvStorageKey yet
    if (execute) {
      const appsWithoutSnap = await db.execute(
        sql`SELECT a.id, c.storage_key, c.file_name, c.mime_type
            FROM job_applications a
            JOIN cv_documents c ON c.id = a.cv_document_id
            WHERE a.cv_storage_key IS NULL AND c.storage_key <> ''`
      );
      for (const row of appsWithoutSnap.rows) {
        const r = row as { id: number; storage_key: string; file_name: string; mime_type: string };
        const snapKey = buildSnapshotStorageKey(r.id, r.file_name);
        if (snapKey && r.storage_key) {
          summary.storage.scanned += 1;
        }
      }
    }
  }

  if (execute) {
    await resetSerialSequences();
  }

  console.log('[ResuMind Migration] Completed summary:');
  console.log(JSON.stringify(summary, null, 2));
}

runMigration()
  .catch((err) => {
    console.error('[ResuMind Migration] Fatal error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
