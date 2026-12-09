import { Router } from 'express';
import { and, eq, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { blocks, connections, follows, profiles, users } from '../../db/schema.ts';
import { nextNumericId } from '../../shared/ids.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import { createNotification } from '../services/notifications.ts';

const router = Router();

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

router.get('/overview', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({
      connections: [],
      incomingRequests: [],
      outgoingRequests: [],
      suggestions: [],
      blockedUsers: [],
      followingIds: [],
    });
  }

  const userId = req.dbUser!.id;
  const [connRows, followRows, blockRows, publicProfiles] = await Promise.all([
    db
      .select()
      .from(connections)
      .where(or(eq(connections.requesterId, userId), eq(connections.recipientId, userId))),
    db.select().from(follows).where(eq(follows.followerId, userId)),
    db
      .select()
      .from(blocks)
      .where(or(eq(blocks.blockerId, userId), eq(blocks.blockedId, userId))),
    db
      .select({
        profile: profiles,
        user: { id: users.id, fullName: users.fullName, status: users.status },
      })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.userId))
      .where(
        and(
          eq(profiles.visibility, 'public'),
          eq(users.status, 'active'),
          ne(profiles.userId, userId)
        )
      )
      .limit(60),
  ]);

  const blockedSet = new Set<number>();
  const blockedIdsByMe: Array<{ userId: number; reason: string | null }> = [];
  for (const b of blockRows) {
    if (b.blockerId === userId) {
      blockedSet.add(b.blockedId);
      blockedIdsByMe.push({ userId: b.blockedId, reason: b.reason ?? null });
    } else {
      blockedSet.add(b.blockerId);
    }
  }

  const followingIds = followRows.map((f) => f.followingId);
  const followingSet = new Set(followingIds);

  const personMap = new Map<
    number,
    {
      id: number;
      fullName: string;
      headline: string;
      location: string;
      country: string;
      currentPosition: string;
      avatarUrl: string;
      skills: string[];
      visibility: string;
      isFollowing: boolean;
    }
  >();

  for (const row of publicProfiles) {
    personMap.set(row.user.id, {
      id: row.user.id,
      fullName: row.user.fullName,
      headline: row.profile.headline,
      location: row.profile.location,
      country: row.profile.country,
      currentPosition: row.profile.currentPosition,
      avatarUrl: row.profile.avatarUrl,
      skills: row.profile.skills || [],
      visibility: row.profile.visibility,
      isFollowing: followingSet.has(row.user.id),
    });
  }

  // Hydrate any connected/pending or blocked users whose visibility might not be public
  const neededPeerIds = new Set<number>();
  for (const c of connRows) {
    const peerId = c.requesterId === userId ? c.recipientId : c.requesterId;
    if (!blockedSet.has(peerId) && !personMap.has(peerId)) neededPeerIds.add(peerId);
  }
  for (const b of blockedIdsByMe) {
    if (!personMap.has(b.userId)) neededPeerIds.add(b.userId);
  }

  if (neededPeerIds.size > 0) {
    const extraRows = await db
      .select({
        profile: profiles,
        user: { id: users.id, fullName: users.fullName },
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id));

    for (const r of extraRows) {
      if (neededPeerIds.has(r.user.id)) {
        personMap.set(r.user.id, {
          id: r.user.id,
          fullName: r.user.fullName,
          headline: r.profile?.headline || 'ResuMind Member',
          location: r.profile?.location || '',
          country: r.profile?.country || '',
          currentPosition: r.profile?.currentPosition || '',
          avatarUrl: r.profile?.avatarUrl || '',
          skills: r.profile?.skills || [],
          visibility: r.profile?.visibility || 'public',
          isFollowing: followingSet.has(r.user.id),
        });
      }
    }
  }

  const acceptedIds = new Set<number>();
  const pendingPeerIds = new Set<number>();
  const incomingRequests: Array<{
    connectionId: number;
    user: NonNullable<ReturnType<typeof personMap.get>>;
    createdAt: string;
  }> = [];
  const outgoingRequests: Array<{
    connectionId: number;
    user: NonNullable<ReturnType<typeof personMap.get>>;
    createdAt: string;
  }> = [];

  for (const c of connRows) {
    const peerId = c.requesterId === userId ? c.recipientId : c.requesterId;
    if (blockedSet.has(peerId)) continue;
    const peer = personMap.get(peerId);
    if (!peer) continue;

    if (c.status === 'accepted') {
      acceptedIds.add(peerId);
    } else if (c.status === 'pending') {
      pendingPeerIds.add(peerId);
      const entry = {
        connectionId: c.id,
        user: peer,
        createdAt: c.createdAt.toISOString(),
      };
      if (c.recipientId === userId) incomingRequests.push(entry);
      else outgoingRequests.push(entry);
    }
  }

  const connectedList = Array.from(acceptedIds)
    .map((id) => personMap.get(id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const suggestions = Array.from(personMap.values()).filter(
    (p) => !blockedSet.has(p.id) && !acceptedIds.has(p.id) && !pendingPeerIds.has(p.id)
  );

  const blockedUsers = blockedIdsByMe.map((b) => ({
    userId: b.userId,
    fullName: personMap.get(b.userId)?.fullName || `Member #${b.userId}`,
    reason: b.reason,
  }));

  res.json({
    connections: connectedList,
    incomingRequests,
    outgoingRequests,
    suggestions,
    blockedUsers,
    followingIds,
  });
});

router.post('/connect', requireAuth, async (req: AuthRequest, res) => {
  const parsed = z.object({ recipientId: z.number().int().positive() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid recipientId' });
  }
  const userId = req.dbUser!.id;
  const recipientId = parsed.data.recipientId;
  if (recipientId === userId) {
    return res.status(400).json({ error: 'Cannot connect with yourself' });
  }

  if (!isPostgresActive()) {
    return res.status(201).json({
      connection: {
        id: nextNumericId(),
        requesterId: userId,
        recipientId,
        status: 'pending',
      },
    });
  }

  const [targetUser] = await db
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.id, recipientId))
    .limit(1);
  if (!targetUser || targetUser.status !== 'active') {
    return res.status(404).json({ error: 'User not found' });
  }

  const [blocked] = await db
    .select({ id: blocks.id })
    .from(blocks)
    .where(
      or(
        and(eq(blocks.blockerId, userId), eq(blocks.blockedId, recipientId)),
        and(eq(blocks.blockerId, recipientId), eq(blocks.blockedId, userId))
      )
    )
    .limit(1);
  if (blocked) {
    return res.status(403).json({ error: 'Cannot send request to this user' });
  }

  const [existing] = await db
    .select()
    .from(connections)
    .where(
      or(
        and(eq(connections.requesterId, userId), eq(connections.recipientId, recipientId)),
        and(eq(connections.requesterId, recipientId), eq(connections.recipientId, userId))
      )
    )
    .limit(1);

  if (existing) {
    if (existing.status === 'rejected') {
      await db.delete(connections).where(eq(connections.id, existing.id));
    } else {
      return res.status(409).json({ error: `Connection already ${existing.status}` });
    }
  }

  const [created] = await db
    .insert(connections)
    .values({
      requesterId: userId,
      recipientId,
      status: 'pending',
    })
    .returning();

  await createNotification({
    userId: recipientId,
    actorId: userId,
    type: 'connection_request',
    title: `${req.dbUser!.fullName} sent you a connection invitation`,
    linkTab: 'network',
    entityId: created.id,
  });

  res.status(201).json({ connection: created });
});

router.post('/requests/:id/respond', requireAuth, async (req: AuthRequest, res) => {
  const connectionId = Number(req.params.id);
  const parsed = z.object({ action: z.enum(['accept', 'reject']) }).safeParse(req.body);
  if (!Number.isInteger(connectionId) || connectionId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid request parameters' });
  }

  const nextStatus = parsed.data.action === 'accept' ? 'accepted' : 'rejected';

  if (!isPostgresActive()) {
    return res.json({ connection: { id: connectionId, status: nextStatus } });
  }

  const userId = req.dbUser!.id;
  const [conn] = await db
    .select()
    .from(connections)
    .where(and(eq(connections.id, connectionId), eq(connections.recipientId, userId)))
    .limit(1);

  if (!conn) {
    return res.status(404).json({ error: 'Connection request not found' });
  }

  const [updated] = await db
    .update(connections)
    .set({ status: nextStatus, updatedAt: new Date() })
    .where(eq(connections.id, connectionId))
    .returning();

  if (nextStatus === 'accepted') {
    await db
      .insert(follows)
      .values({ followerId: userId, followingId: conn.requesterId })
      .onConflictDoNothing();

    await createNotification({
      userId: conn.requesterId,
      actorId: userId,
      type: 'connection_accepted',
      title: `${req.dbUser!.fullName} accepted your connection invitation`,
      linkTab: 'network',
      entityId: connectionId,
    });
  }

  res.json({ connection: updated });
});

router.delete('/connections/:targetUserId', requireAuth, async (req: AuthRequest, res) => {
  const targetUserId = Number(req.params.targetUserId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  if (isPostgresActive()) {
    const userId = req.dbUser!.id;
    await db
      .delete(connections)
      .where(
        or(
          and(eq(connections.requesterId, userId), eq(connections.recipientId, targetUserId)),
          and(eq(connections.requesterId, targetUserId), eq(connections.recipientId, userId))
        )
      );
  }

  res.json({ removed: true });
});

router.post('/follow/:targetUserId', requireAuth, async (req: AuthRequest, res) => {
  const targetUserId = Number(req.params.targetUserId);
  const userId = req.dbUser!.id;
  if (!Number.isInteger(targetUserId) || targetUserId <= 0 || targetUserId === userId) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  if (!isPostgresActive()) {
    return res.json({ following: true });
  }

  const [existing] = await db
    .select({ id: follows.id })
    .from(follows)
    .where(and(eq(follows.followerId, userId), eq(follows.followingId, targetUserId)))
    .limit(1);

  if (existing) {
    await db.delete(follows).where(eq(follows.id, existing.id));
    return res.json({ following: false });
  }

  await db
    .insert(follows)
    .values({ followerId: userId, followingId: targetUserId })
    .onConflictDoNothing();
  res.json({ following: true });
});

router.post('/block/:targetUserId', requireAuth, async (req: AuthRequest, res) => {
  const targetUserId = Number(req.params.targetUserId);
  const userId = req.dbUser!.id;
  if (!Number.isInteger(targetUserId) || targetUserId <= 0 || targetUserId === userId) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  if (isPostgresActive()) {
    const reason =
      typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null;

    await db.transaction(async (tx) => {
      await tx
        .insert(blocks)
        .values({ blockerId: userId, blockedId: targetUserId, reason })
        .onConflictDoNothing();

      await tx
        .delete(connections)
        .where(
          or(
            and(eq(connections.requesterId, userId), eq(connections.recipientId, targetUserId)),
            and(eq(connections.requesterId, targetUserId), eq(connections.recipientId, userId))
          )
        );

      await tx
        .delete(follows)
        .where(
          or(
            and(eq(follows.followerId, userId), eq(follows.followingId, targetUserId)),
            and(eq(follows.followerId, targetUserId), eq(follows.followingId, userId))
          )
        );
    });
  }

  res.json({ blocked: true });
});

router.delete('/block/:targetUserId', requireAuth, async (req: AuthRequest, res) => {
  const targetUserId = Number(req.params.targetUserId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }
  if (isPostgresActive()) {
    await db
      .delete(blocks)
      .where(and(eq(blocks.blockerId, req.dbUser!.id), eq(blocks.blockedId, targetUserId)));
  }
  res.json({ unblocked: true });
});

export default router;
