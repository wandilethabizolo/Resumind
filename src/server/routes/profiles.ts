import { Router } from 'express';
import { and, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import {
  blocks,
  connections,
  follows,
  jobs,
  organizations,
  posts,
  profiles,
  trendingKeywords,
  users,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';

const router = Router();

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

async function getBlockedPeerIdSet(userId: number): Promise<Set<number>> {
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

router.get('/', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ profiles: [] });
  }

  const qStr = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const country = typeof req.query.country === 'string' ? req.query.country.trim() : '';
  const openToWork = req.query.openToWork === 'true';

  const [blockedIds, rows] = await Promise.all([
    getBlockedPeerIdSet(req.dbUser!.id),
    db
      .select({
        profile: profiles,
        user: {
          id: users.id,
          fullName: users.fullName,
          email: users.email,
          status: users.status,
        },
      })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.userId))
      .where(
        and(
          eq(profiles.visibility, 'public'),
          eq(users.status, 'active'),
          country ? eq(profiles.country, country) : sql`true`,
          openToWork ? eq(profiles.openToWork, true) : sql`true`,
          qStr
            ? or(
                ilike(users.fullName, `%${qStr}%`),
                ilike(profiles.headline, `%${qStr}%`),
                ilike(profiles.location, `%${qStr}%`),
                ilike(profiles.currentPosition, `%${qStr}%`),
                sql`${profiles.skills}::text ilike ${`%${qStr}%`}`
              )
            : sql`true`
        )
      )
      .limit(60),
  ]);

  const filtered = rows
    .filter((r) => !blockedIds.has(r.user.id))
    .slice(0, 40)
    .map((r) => ({
      userId: r.user.id,
      fullName: r.user.fullName,
      email: r.profile.showEmail ? r.profile.contactEmail || r.user.email : '',
      headline: r.profile.headline,
      location: r.profile.location,
      country: r.profile.country,
      currentPosition: r.profile.currentPosition,
      avatarUrl: r.profile.avatarUrl,
      openToWork: r.profile.openToWork,
      skills: r.profile.skills || [],
    }));

  res.json({ profiles: filtered });
});

router.get('/trending', requireAuth, async (_req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ keywords: [] });
  }

  const [kwRows, postRows, jobRows, orgRows, profRows] = await Promise.all([
    db
      .select()
      .from(trendingKeywords)
      .orderBy(desc(trendingKeywords.count))
      .limit(60)
      .catch(() => []),
    db
      .select({ topic: posts.topic })
      .from(posts)
      .where(eq(posts.moderationStatus, 'approved'))
      .orderBy(desc(posts.createdAt))
      .limit(60)
      .catch(() => []),
    db
      .select({ title: jobs.title })
      .from(jobs)
      .where(eq(jobs.status, 'published'))
      .orderBy(desc(jobs.createdAt))
      .limit(40)
      .catch(() => []),
    db
      .select({ industry: organizations.industry })
      .from(organizations)
      .where(eq(organizations.status, 'active'))
      .limit(40)
      .catch(() => []),
    db
      .select({ skills: profiles.skills })
      .from(profiles)
      .where(eq(profiles.visibility, 'public'))
      .limit(40)
      .catch(() => []),
  ]);

  const tally = new Map<string, { keyword: string; count: number; score: number; category: string }>();
  const addKw = (raw: string, weight: number, category: string, explicitCount = 0) => {
    const cleaned = raw.trim();
    if (cleaned.length < 2 || cleaned.length > 60) return;
    const key = cleaned.toLowerCase();
    const ex = tally.get(key);
    if (ex) {
      ex.score += weight;
      if (category === 'Searched') {
        ex.count += explicitCount || 1;
        ex.category = 'Searched';
      }
    } else {
      tally.set(key, {
        keyword: cleaned,
        count: category === 'Searched' ? explicitCount || 1 : 0,
        score: weight,
        category,
      });
    }
  };

  kwRows.forEach((k) => addKw(k.keyword, k.count * 3, k.category || 'Searched', k.count));
  postRows.forEach((p) => {
    if (p.topic && p.topic.toLowerCase() !== 'general') addKw(p.topic, 1.5, 'Topic');
  });
  jobRows.forEach((j) => addKw(j.title, 1.5, 'Job'));
  orgRows.forEach((o) => addKw(o.industry, 1.2, 'Industry'));
  profRows.forEach((p) => {
    (p.skills || []).forEach((s) => addKw(String(s), 1, 'Skill'));
  });

  const keywords = Array.from(tally.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ keyword, count, category }) => ({ keyword, count, category }));

  res.json({ keywords });
});

router.post('/trending', requireAuth, async (req: AuthRequest, res) => {
  const parsed = z.object({ query: z.string().trim().min(2).max(80) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid search query' });
  }

  if (isPostgresActive()) {
    const kw = parsed.data.query.trim();
    const existing = await db
      .select()
      .from(trendingKeywords)
      .where(and(sql`lower(${trendingKeywords.keyword}) = lower(${kw})`, eq(trendingKeywords.category, 'Searched')))
      .limit(1)
      .then((r) => r[0]);

    if (existing) {
      await db
        .update(trendingKeywords)
        .set({ count: existing.count + 1, updatedAt: new Date() })
        .where(eq(trendingKeywords.id, existing.id));
    } else {
      await db
        .insert(trendingKeywords)
        .values({ keyword: kw, category: 'Searched', count: 1 })
        .onConflictDoNothing();
    }
  }

  res.status(201).json({ recorded: true });
});

router.put('/me', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ profile: null, fullName: req.dbUser!.fullName });
  }

  const schema = z.object({
    fullName: z.string().trim().min(2).max(120).optional(),
    headline: z.string().max(220).optional(),
    about: z.string().max(4000).optional(),
    location: z.string().max(120).optional(),
    country: z.string().max(80).optional(),
    currentPosition: z.string().max(160).optional(),
    avatarUrl: z.string().max(250000).optional(),
    coverUrl: z.string().max(350000).optional(),
    website: z.string().max(300).optional(),
    linkedinUrl: z.string().max(300).optional(),
    githubUrl: z.string().max(300).optional(),
    visibility: z.enum(['public', 'connections', 'private']).optional(),
    showEmail: z.boolean().optional(),
    openToWork: z.boolean().optional(),
    readReceiptsEnabled: z.boolean().optional(),
    experiences: z.array(z.any()).max(40).optional(),
    education: z.array(z.any()).max(20).optional(),
    skills: z.array(z.string()).max(50).optional(),
    certificates: z.array(z.any()).max(30).optional(),
    projects: z.array(z.any()).max(30).optional(),
    achievements: z.array(z.string()).max(30).optional(),
    languages: z.array(z.string()).max(20).optional(),
  });

  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid profile update payload' });
  }

  const dbUser = req.dbUser!;
  const body = parsed.data;
  const nextFullName = body.fullName || dbUser.fullName;

  if (body.fullName && body.fullName !== dbUser.fullName) {
    await db
      .update(users)
      .set({ fullName: nextFullName, updatedAt: new Date() })
      .where(eq(users.id, dbUser.id));
  }

  const existing = await db
    .select()
    .from(profiles)
    .where(eq(profiles.userId, dbUser.id))
    .limit(1)
    .then((r) => r[0]);

  const nextShowEmail = body.showEmail ?? existing?.showEmail ?? false;
  const values = {
    headline: body.headline ?? existing?.headline ?? 'Professional on ResuMind',
    about: body.about ?? existing?.about ?? '',
    location: body.location ?? existing?.location ?? 'Mbabane',
    country: body.country ?? existing?.country ?? 'Eswatini',
    currentPosition: body.currentPosition ?? existing?.currentPosition ?? '',
    avatarUrl: body.avatarUrl ?? existing?.avatarUrl ?? '',
    coverUrl: body.coverUrl ?? existing?.coverUrl ?? '',
    website: body.website ?? existing?.website ?? '',
    linkedinUrl: body.linkedinUrl ?? existing?.linkedinUrl ?? '',
    githubUrl: body.githubUrl ?? existing?.githubUrl ?? '',
    visibility: body.visibility ?? (existing?.visibility as 'public' | 'connections' | 'private') ?? 'public',
    showEmail: nextShowEmail,
    contactEmail: nextShowEmail ? dbUser.email : '',
    openToWork: body.openToWork ?? existing?.openToWork ?? true,
    readReceiptsEnabled: body.readReceiptsEnabled ?? existing?.readReceiptsEnabled ?? true,
    experiences: body.experiences ?? existing?.experiences ?? [],
    education: body.education ?? existing?.education ?? [],
    skills: body.skills ?? existing?.skills ?? [],
    certificates: body.certificates ?? existing?.certificates ?? [],
    projects: body.projects ?? existing?.projects ?? [],
    achievements: body.achievements ?? existing?.achievements ?? [],
    languages: body.languages ?? existing?.languages ?? [],
    updatedAt: new Date(),
  };

  let savedProfile;
  if (existing) {
    [savedProfile] = await db
      .update(profiles)
      .set(values)
      .where(eq(profiles.userId, dbUser.id))
      .returning();
  } else {
    [savedProfile] = await db
      .insert(profiles)
      .values({ userId: dbUser.id, ...values })
      .returning();
  }

  res.json({
    profile: {
      ...savedProfile,
      fullName: nextFullName,
      email: savedProfile.showEmail ? savedProfile.contactEmail || dbUser.email : '',
    },
    fullName: nextFullName,
  });
});

router.get('/:id', requireAuth, async (req: AuthRequest, res) => {
  const targetUserId = Number(req.params.id);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: 'Invalid profile user ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Profile not found' });
  }

  const viewerId = req.dbUser!.id;
  const isSelf = targetUserId === viewerId;
  const isStaff = ['moderator', 'admin', 'superadmin'].includes(req.dbUser!.role);

  if (!isSelf) {
    const blockedIds = await getBlockedPeerIdSet(viewerId);
    if (blockedIds.has(targetUserId)) {
      return res.status(404).json({ error: 'Profile not found' });
    }
  }

  const row = await db
    .select({
      profile: profiles,
      user: {
        id: users.id,
        fullName: users.fullName,
        email: users.email,
        status: users.status,
      },
    })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(eq(profiles.userId, targetUserId))
    .limit(1)
    .then((r) => r[0]);

  if (!row || (row.user.status !== 'active' && !isStaff)) {
    return res.status(404).json({ error: 'Profile not found' });
  }

  const [connRows, followRow] = await Promise.all([
    db
      .select()
      .from(connections)
      .where(or(eq(connections.requesterId, targetUserId), eq(connections.recipientId, targetUserId))),
    !isSelf
      ? db
          .select({ id: follows.id })
          .from(follows)
          .where(and(eq(follows.followerId, viewerId), eq(follows.followingId, targetUserId)))
          .limit(1)
          .then((r) => r[0])
      : Promise.resolve(undefined),
  ]);

  let connectionsCount = 0;
  let connectionStatus: 'none' | 'pending_sent' | 'pending_received' | 'connected' = 'none';
  let connectionId: number | null = null;

  for (const c of connRows) {
    if (c.status === 'accepted') connectionsCount += 1;
    if (!isSelf && (c.requesterId === viewerId || c.recipientId === viewerId)) {
      if (c.status === 'accepted') {
        connectionStatus = 'connected';
        connectionId = c.id;
      } else if (c.status === 'pending') {
        connectionStatus = c.requesterId === viewerId ? 'pending_sent' : 'pending_received';
        connectionId = c.id;
      }
    }
  }

  if (row.profile.visibility === 'private' && !isSelf && !isStaff) {
    return res.status(403).json({ error: 'This profile is set to private' });
  }
  if (
    row.profile.visibility === 'connections' &&
    !isSelf &&
    !isStaff &&
    connectionStatus !== 'connected'
  ) {
    return res.status(403).json({ error: 'Profile is visible to connections only' });
  }

  res.json({
    profile: {
      ...row.profile,
      fullName: row.user.fullName,
      email: isSelf || row.profile.showEmail ? row.profile.contactEmail || row.user.email : '',
    },
    meta: {
      isSelf,
      connectionsCount,
      connectionStatus,
      connectionId,
      isFollowing: Boolean(followRow),
    },
  });
});

export default router;
