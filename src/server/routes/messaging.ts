import { Router } from 'express';
import { and, desc, eq, inArray, lt, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import {
  blocks,
  connections,
  conversationMembers,
  conversations,
  messages,
  profiles,
  users,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import { createNotification } from '../services/notifications.ts';
import { emitToConversation, emitToUser } from '../socket.ts';

const router = Router();

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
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

async function getAcceptedConnectionIds(userId: number): Promise<Set<number>> {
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
      conversations: [],
      totalUnreadMessages: 0,
      readReceiptsEnabled: true,
    });
  }

  const userId = req.dbUser!.id;
  const [myProfile, blockedIds, acceptedConns, myMemberRows] = await Promise.all([
    db
      .select({ readReceiptsEnabled: profiles.readReceiptsEnabled })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1)
      .then((r) => r[0]),
    getBlockedPeerIds(userId),
    getAcceptedConnectionIds(userId),
    db
      .select({
        member: conversationMembers,
        conv: conversations,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(eq(conversationMembers.userId, userId))
      .orderBy(desc(conversations.updatedAt)),
  ]);

  const myReadReceiptsEnabled = myProfile?.readReceiptsEnabled !== false;
  const convIds = myMemberRows.map((r) => r.conv.id);

  const [peerMemberRows, allConvMessages] =
    convIds.length > 0
      ? await Promise.all([
          db
            .select({
              member: conversationMembers,
              user: { id: users.id, fullName: users.fullName },
              profile: {
                headline: profiles.headline,
                avatarUrl: profiles.avatarUrl,
                readReceiptsEnabled: profiles.readReceiptsEnabled,
              },
            })
            .from(conversationMembers)
            .innerJoin(users, eq(users.id, conversationMembers.userId))
            .leftJoin(profiles, eq(profiles.userId, users.id))
            .where(
              and(
                inArray(conversationMembers.conversationId, convIds),
                ne(conversationMembers.userId, userId)
              )
            ),
          db
            .select()
            .from(messages)
            .where(inArray(messages.conversationId, convIds))
            .orderBy(desc(messages.createdAt)),
        ])
      : [[], []];

  const peerByConv = new Map<number, (typeof peerMemberRows)[number]>();
  for (const p of peerMemberRows) {
    peerByConv.set(p.member.conversationId, p);
  }

  const msgsByConv = new Map<number, typeof allConvMessages>();
  for (const m of allConvMessages) {
    const list = msgsByConv.get(m.conversationId) || [];
    list.push(m);
    msgsByConv.set(m.conversationId, list);
  }

  let totalUnreadMessages = 0;
  const resultConvs = myMemberRows
    .filter(({ conv }) => {
      const peer = peerByConv.get(conv.id);
      return !peer || !blockedIds.has(peer.user.id);
    })
    .map(({ member: myMem, conv }) => {
      const peer = peerByConv.get(conv.id);
      const peerId = peer?.user.id ?? null;
      const convMsgs = msgsByConv.get(conv.id) || [];
      const lastMsg = convMsgs[0]
        ? {
            id: convMsgs[0].id,
            conversationId: conv.id,
            senderId: convMsgs[0].senderId,
            content: convMsgs[0].content,
            createdAt: convMsgs[0].createdAt.toISOString(),
          }
        : null;

      const unreadCount = convMsgs.filter(
        (m) => m.senderId !== userId && m.createdAt.getTime() > myMem.lastReadAt.getTime()
      ).length;
      totalUnreadMessages += unreadCount;

      const peerReadReceiptsEnabled = peer?.profile?.readReceiptsEnabled !== false;
      const canShareReceipts = Boolean(myReadReceiptsEnabled && peerReadReceiptsEnabled);

      return {
        id: conv.id,
        isRequest: !myMem.accepted,
        peerAccepted: peer ? peer.member.accepted : true,
        isConnected: peerId ? acceptedConns.has(peerId) : false,
        unreadCount,
        updatedAt: conv.updatedAt.toISOString(),
        peer: peer
          ? {
              userId: peer.user.id,
              fullName: peer.user.fullName,
              headline: peer.profile?.headline || '',
              avatarUrl: peer.profile?.avatarUrl || '',
              lastReadAt: canShareReceipts ? peer.member.lastReadAt.toISOString() : null,
              readReceiptsEnabled: peerReadReceiptsEnabled,
            }
          : null,
        lastMessage: lastMsg,
      };
    });

  res.json({
    conversations: resultConvs,
    totalUnreadMessages,
    readReceiptsEnabled: myReadReceiptsEnabled,
  });
});

router.post('/', requireAuth, async (req: AuthRequest, res) => {
  const parsed = z.object({ recipientId: z.number().int().positive() }).safeParse(req.body);
  const userId = req.dbUser!.id;
  if (!parsed.success || parsed.data.recipientId === userId) {
    return res.status(400).json({ error: 'Invalid recipientId' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Recipient not found' });
  }

  const recipientId = parsed.data.recipientId;
  const [recipient, blockedIds, acceptedConns] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.id, recipientId)).limit(1).then((r) => r[0]),
    getBlockedPeerIds(userId),
    getAcceptedConnectionIds(userId),
  ]);

  if (!recipient) {
    return res.status(404).json({ error: 'Recipient not found' });
  }
  if (blockedIds.has(recipientId)) {
    return res.status(403).json({ error: 'Messaging is unavailable with this user' });
  }
  if (!acceptedConns.has(recipientId)) {
    return res.status(403).json({
      error: 'You can only message users you are connected with. Send a connection invitation first.',
    });
  }

  // Check if 1:1 conversation already exists between userId and recipientId
  const myConvs = await db
    .select({ conversationId: conversationMembers.conversationId })
    .from(conversationMembers)
    .where(eq(conversationMembers.userId, userId));

  const myConvIds = myConvs.map((c) => c.conversationId);
  if (myConvIds.length > 0) {
    const [shared] = await db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(
        and(
          inArray(conversationMembers.conversationId, myConvIds),
          eq(conversationMembers.userId, recipientId)
        )
      )
      .limit(1);

    if (shared) {
      return res.json({ conversationId: shared.conversationId, isRequest: false });
    }
  }

  const created = await db.transaction(async (tx) => {
    const [conv] = await tx.insert(conversations).values({ isRequest: false }).returning();
    await tx.insert(conversationMembers).values([
      { conversationId: conv.id, userId, accepted: true, lastReadAt: new Date() },
      { conversationId: conv.id, userId: recipientId, accepted: true, lastReadAt: new Date(0) },
    ]);
    return conv;
  });

  res.status(201).json({ conversationId: created.id, isRequest: false });
});

router.get('/:id/messages', requireAuth, async (req: AuthRequest, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: 'Invalid conversation ID' });
  }
  if (!isPostgresActive()) {
    return res.json({ messages: [], hasMore: false });
  }

  const userId = req.dbUser!.id;
  const [membership] = await db
    .select()
    .from(conversationMembers)
    .where(
      and(
        eq(conversationMembers.conversationId, conversationId),
        eq(conversationMembers.userId, userId)
      )
    )
    .limit(1);

  if (!membership) {
    return res.status(403).json({ error: 'Not authorized to access this conversation' });
  }

  const beforeId = req.query.before ? Number(req.query.before) : null;
  const limitNum = Math.min(100, Math.max(10, Number(req.query.limit) || 50));

  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        beforeId ? lt(messages.id, beforeId) : undefined
      )
    )
    .orderBy(desc(messages.id))
    .limit(limitNum + 1);

  const hasMore = rows.length > limitNum;
  const chronological = rows
    .slice(0, limitNum)
    .reverse()
    .map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      senderId: m.senderId,
      content: m.content,
      createdAt: m.createdAt.toISOString(),
    }));

  if (!beforeId) {
    await db
      .update(conversationMembers)
      .set({ lastReadAt: new Date() })
      .where(eq(conversationMembers.id, membership.id))
      .catch(() => {});
  }

  res.json({ messages: chronological, hasMore });
});

router.post('/:id/messages', requireAuth, async (req: AuthRequest, res) => {
  const conversationId = Number(req.params.id);
  const parsed = z.object({ content: z.string().trim().min(1).max(4000) }).safeParse(req.body);
  if (!Number.isInteger(conversationId) || conversationId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid message payload' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Conversation not found' });
  }

  const userId = req.dbUser!.id;
  const members = await db
    .select()
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId));

  const myMem = members.find((m) => m.userId === userId);
  if (!myMem) {
    return res.status(403).json({ error: 'Not authorized to send messages in this conversation' });
  }
  const peerMem = members.find((m) => m.userId !== userId);
  if (!peerMem) {
    return res.status(403).json({ error: 'The other participant is no longer in this conversation.' });
  }

  const [blockedIds, acceptedConns] = await Promise.all([
    getBlockedPeerIds(userId),
    getAcceptedConnectionIds(userId),
  ]);
  if (blockedIds.has(peerMem.userId)) {
    return res.status(403).json({ error: 'Cannot message a blocked user' });
  }
  if (!acceptedConns.has(peerMem.userId)) {
    return res.status(403).json({ error: 'You can only message users you are connected with.' });
  }

  const now = new Date();
  const [inserted] = await db.transaction(async (tx) => {
    const [msg] = await tx
      .insert(messages)
      .values({
        conversationId,
        senderId: userId,
        content: parsed.data.content,
      })
      .returning();

    await tx
      .update(conversations)
      .set({ updatedAt: now })
      .where(eq(conversations.id, conversationId));

    await tx
      .update(conversationMembers)
      .set({ lastReadAt: now })
      .where(eq(conversationMembers.id, myMem.id));

    return [msg];
  });

  const responseMessage = {
    id: inserted.id,
    conversationId,
    senderId: userId,
    content: inserted.content,
    createdAt: inserted.createdAt.toISOString(),
  };

  emitToConversation(conversationId, 'message:new', responseMessage);
  emitToUser(peerMem.userId, 'message:new', responseMessage);

  await createNotification({
    userId: peerMem.userId,
    actorId: userId,
    type: 'message',
    title: `New message from ${req.dbUser!.fullName}`,
    body: parsed.data.content.slice(0, 100),
    linkTab: 'messages',
    entityId: conversationId,
  });

  res.status(201).json({ message: responseMessage });
});

router.post('/:id/accept', requireAuth, async (req: AuthRequest, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: 'Invalid conversation ID' });
  }

  if (isPostgresActive()) {
    await db
      .update(conversationMembers)
      .set({ accepted: true })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, req.dbUser!.id)
        )
      );
    await db
      .update(conversations)
      .set({ isRequest: false, updatedAt: new Date() })
      .where(eq(conversations.id, conversationId));
  }

  res.json({ accepted: true });
});

router.post('/:id/read', requireAuth, async (req: AuthRequest, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: 'Invalid conversation ID' });
  }

  const userId = req.dbUser!.id;
  const readAt = new Date();
  let readReceiptsEnabled = true;

  if (isPostgresActive()) {
    const [prof] = await db
      .select({ readReceiptsEnabled: profiles.readReceiptsEnabled })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);
    readReceiptsEnabled = prof?.readReceiptsEnabled !== false;

    await db
      .update(conversationMembers)
      .set({ lastReadAt: readAt })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId)
        )
      );
  }

  const readAtIso = readAt.toISOString();
  if (readReceiptsEnabled) {
    emitToConversation(conversationId, 'conversation:read', {
      conversationId,
      userId,
      readAt: readAtIso,
    });
  }

  res.json({ read: true, readAt: readAtIso, readReceiptsEnabled });
});

router.post('/:id/notify-socket', requireAuth, async (req: AuthRequest, res) => {
  const conversationId = Number(req.params.id);
  const schema = z.object({
    peerUserId: z.number().int().positive(),
    message: z.record(z.string(), z.unknown()),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(conversationId) || conversationId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid socket notification payload' });
  }
  emitToConversation(conversationId, 'message:new', parsed.data.message);
  emitToUser(parsed.data.peerUserId, 'message:new', parsed.data.message);
  emitToUser(parsed.data.peerUserId, 'notification:new', { type: 'message' });
  res.json({ emitted: true });
});

router.delete('/:id/messages/:messageId', requireAuth, async (req: AuthRequest, res) => {
  const conversationId = Number(req.params.id);
  const messageId = Number(req.params.messageId);
  if (!Number.isInteger(conversationId) || conversationId <= 0 || !Number.isInteger(messageId) || messageId <= 0) {
    return res.status(400).json({ error: 'Invalid conversation or message ID' });
  }

  if (isPostgresActive()) {
    const [deleted] = await db
      .delete(messages)
      .where(
        and(
          eq(messages.id, messageId),
          eq(messages.conversationId, conversationId),
          eq(messages.senderId, req.dbUser!.id)
        )
      )
      .returning({ id: messages.id });
    if (!deleted) {
      return res.status(404).json({ error: 'Message not found or not owned by you' });
    }
  }

  emitToConversation(conversationId, 'message:deleted', { conversationId, messageId });
  res.json({ deleted: true, messageId });
});

router.delete('/:id', requireAuth, async (req: AuthRequest, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: 'Invalid conversation ID' });
  }

  if (isPostgresActive()) {
    await db
      .delete(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, req.dbUser!.id)
        )
      );
  }

  res.json({ deleted: true, dismissed: true });
});

export default router;
