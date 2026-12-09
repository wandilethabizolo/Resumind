import crypto from 'crypto';
import { Router } from 'express';
import { and, asc, desc, eq, gt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import {
  aiDocuments,
  conversationMembers,
  cvDocuments,
  jobApplications,
  messages,
  notifications,
  organizationMembers,
  organizations,
  posts,
  profiles,
  sessions,
  users,
} from '../../db/schema.ts';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../../lib/supabase-admin.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import { getClientIp, recordAuditEvent } from '../services/audit.ts';
import { USER_LIMITS } from '../services/limits.ts';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from '../services/totp.ts';

interface InMemorySession {
  id: number;
  userId: number;
  sessionKey: string;
  userAgent: string;
  ipAddress: string;
  mfaVerified: boolean;
  revoked: boolean;
  lastActiveAt: string;
  expiresAt: string;
  createdAt: string;
}

const router = Router();
const userSessionsMap = new Map<number, InMemorySession[]>();
const inMemoryAccountTypes = new Map<string, 'professional' | 'student' | 'recruiter' | 'company_admin'>();
const pendingMfaSecrets = new Map<string, { secret: string; exp: number }>();
const activeMfaSecrets = new Map<string, string>();
let nextSessionId = 1;

const accountTypeSchema = z.enum(['professional', 'student', 'recruiter', 'company_admin']);

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

router.post('/session', requireAuth, async (req: AuthRequest, res) => {
  let dbUser = req.dbUser!;
  const requestedInitialTypeParsed = accountTypeSchema.safeParse(req.body?.initialAccountType);
  const requestedInitialType = requestedInitialTypeParsed.success
    ? requestedInitialTypeParsed.data
    : undefined;
  const existingKey =
    typeof req.headers['x-session-key'] === 'string' ? req.headers['x-session-key'].trim() : '';
  const now = new Date();
  const userAgent = (req.headers['user-agent'] || '').slice(0, 255);
  const ipAddress = getClientIp(req);

  if (requestedInitialType) {
    if (isPostgresActive() && dbUser.accountType === 'professional' && requestedInitialType !== 'professional') {
      const [updated] = await db
        .update(users)
        .set({ accountType: requestedInitialType, updatedAt: now })
        .where(eq(users.id, dbUser.id))
        .returning({ accountType: users.accountType });
      if (updated) {
        dbUser = { ...dbUser, accountType: requestedInitialType };
      }
    } else if (!isPostgresActive() && !inMemoryAccountTypes.has(dbUser.uid)) {
      inMemoryAccountTypes.set(dbUser.uid, requestedInitialType);
    }
  }
  if (!isPostgresActive()) {
    const storedType = inMemoryAccountTypes.get(dbUser.uid);
    if (storedType) {
      dbUser = { ...dbUser, accountType: storedType };
    }
  }

  if (isPostgresActive()) {
    try {
      let activeSession = existingKey
        ? await db
            .select()
            .from(sessions)
            .where(
              and(
                eq(sessions.userId, dbUser.id),
                eq(sessions.sessionKey, existingKey),
                eq(sessions.revoked, false),
                gt(sessions.expiresAt, now)
              )
            )
            .limit(1)
            .then((rows) => rows[0])
        : undefined;

      if (activeSession) {
        const [updated] = await db
          .update(sessions)
          .set({ lastActiveAt: now, ipAddress })
          .where(eq(sessions.id, activeSession.id))
          .returning();
        activeSession = updated || activeSession;
      } else {
        const validSessions = await db
          .select({ id: sessions.id })
          .from(sessions)
          .where(
            and(
              eq(sessions.userId, dbUser.id),
              eq(sessions.revoked, false),
              gt(sessions.expiresAt, now)
            )
          )
          .orderBy(asc(sessions.lastActiveAt));

        if (validSessions.length >= USER_LIMITS.MAX_ACTIVE_SESSIONS_PER_USER) {
          const toRevokeCount =
            validSessions.length - USER_LIMITS.MAX_ACTIVE_SESSIONS_PER_USER + 1;
          for (const oldSess of validSessions.slice(0, toRevokeCount)) {
            await db
              .update(sessions)
              .set({ revoked: true })
              .where(eq(sessions.id, oldSess.id));
          }
        }

        const [created] = await db
          .insert(sessions)
          .values({
            userId: dbUser.id,
            sessionKey: crypto.randomBytes(24).toString('hex'),
            userAgent,
            ipAddress,
            mfaVerified: !dbUser.mfaEnabled,
            revoked: false,
            lastActiveAt: now,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          })
          .returning();
        activeSession = created;
      }

      const [profileRow, memberRows, unreadNotifs, unreadMsgs] = await Promise.all([
        db
          .select()
          .from(profiles)
          .where(eq(profiles.userId, dbUser.id))
          .limit(1)
          .then((r) => r[0] || null),
        db
          .select({
            org: organizations,
            memberRole: organizationMembers.role,
          })
          .from(organizationMembers)
          .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
          .where(
            and(
              eq(organizationMembers.userId, dbUser.id),
              eq(organizationMembers.status, 'active'),
              eq(organizations.status, 'active')
            )
          ),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(notifications)
          .where(and(eq(notifications.userId, dbUser.id), eq(notifications.read, false)))
          .then((r) => r[0]?.count ?? 0),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(messages)
          .innerJoin(
            conversationMembers,
            and(
              eq(conversationMembers.conversationId, messages.conversationId),
              eq(conversationMembers.userId, dbUser.id)
            )
          )
          .where(
            and(
              ne(messages.senderId, dbUser.id),
              gt(messages.createdAt, conversationMembers.lastReadAt)
            )
          )
          .then((r) => r[0]?.count ?? 0),
      ]);

      await recordAuditEvent({
        actorId: dbUser.id,
        action: 'auth.session.sync',
        targetType: 'session',
        targetId: activeSession.id,
        ipAddress,
      });

      return res.json({
        sessionKey: activeSession.sessionKey,
        mfaVerified: activeSession.mfaVerified,
        user: dbUser,
        profile: profileRow,
        organizations: memberRows.map((m) => ({
          ...m.org,
          memberRole: m.memberRole,
        })),
        unreadNotifications: unreadNotifs,
        unreadMessages: unreadMsgs,
      });
    } catch (err) {
      console.error('PostgreSQL session sync error:', err);
      return res.status(500).json({ error: 'Unable to initialize user session' });
    }
  }

  // Fallback in-memory session when operating statelessly without DATABASE_URL
  const list = userSessionsMap.get(dbUser.id) || [];
  let active = list.find(
    (s) => existingKey && s.sessionKey === existingKey && !s.revoked && new Date(s.expiresAt) > now
  );
  if (active) {
    active.lastActiveAt = now.toISOString();
  } else {
    const validActive = list.filter((s) => !s.revoked && new Date(s.expiresAt) > now);
    if (validActive.length >= USER_LIMITS.MAX_ACTIVE_SESSIONS_PER_USER) {
      validActive
        .slice(0, validActive.length - USER_LIMITS.MAX_ACTIVE_SESSIONS_PER_USER + 1)
        .forEach((s) => {
          s.revoked = true;
        });
    }
    const newSession: InMemorySession = {
      id: nextSessionId++,
      userId: dbUser.id,
      sessionKey: crypto.randomBytes(24).toString('hex'),
      userAgent,
      ipAddress,
      mfaVerified: true,
      revoked: false,
      lastActiveAt: now.toISOString(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      createdAt: now.toISOString(),
    };
    list.unshift(newSession);
    userSessionsMap.set(dbUser.id, list.slice(0, 25));
    active = newSession;
  }

  return res.json({
    sessionKey: active.sessionKey,
    mfaVerified: active.mfaVerified,
    user: {
      ...dbUser,
      accountType: inMemoryAccountTypes.get(dbUser.uid) || dbUser.accountType,
      mfaEnabled: activeMfaSecrets.has(dbUser.uid),
    },
    profile: null,
    organizations: [],
    unreadNotifications: 0,
    unreadMessages: 0,
  });
});

router.patch('/account-type', requireAuth, async (req: AuthRequest, res) => {
  const parsed = z.object({ accountType: accountTypeSchema }).safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Select a valid account type.' });
  }
  const dbUser = req.dbUser!;
  const nextType = parsed.data.accountType;

  if (isPostgresActive()) {
    await db
      .update(users)
      .set({ accountType: nextType, updatedAt: new Date() })
      .where(eq(users.id, dbUser.id));
    await recordAuditEvent({
      actorId: dbUser.id,
      action: 'auth.account_type.update',
      targetType: 'user',
      targetId: dbUser.id,
      metadata: { accountType: nextType },
      ipAddress: getClientIp(req),
    });
  } else {
    inMemoryAccountTypes.set(dbUser.uid, nextType);
  }

  return res.json({ accountType: nextType });
});

router.get('/sessions', requireAuth, async (req: AuthRequest, res) => {
  const currentKey = (req.headers['x-session-key'] as string) || '';
  if (isPostgresActive()) {
    const rows = await db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, req.dbUser!.id))
      .orderBy(desc(sessions.lastActiveAt))
      .limit(25);
    return res.json({
      sessions: rows.map((s) => ({
        id: s.id,
        userAgent: s.userAgent || '',
        ipAddress: s.ipAddress || '',
        mfaVerified: s.mfaVerified,
        revoked: s.revoked,
        lastActiveAt: s.lastActiveAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
        createdAt: s.createdAt.toISOString(),
        isCurrent: s.sessionKey === currentKey,
      })),
    });
  }

  const rows = (userSessionsMap.get(req.dbUser!.id) || []).map((s) => ({
    id: s.id,
    userAgent: s.userAgent,
    ipAddress: s.ipAddress,
    mfaVerified: s.mfaVerified,
    revoked: s.revoked,
    lastActiveAt: s.lastActiveAt,
    expiresAt: s.expiresAt,
    createdAt: s.createdAt,
    isCurrent: s.sessionKey === currentKey,
  }));
  res.json({ sessions: rows });
});

router.post('/sessions/:id/revoke', requireAuth, async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }
  if (isPostgresActive()) {
    const [updated] = await db
      .update(sessions)
      .set({ revoked: true })
      .where(and(eq(sessions.id, id), eq(sessions.userId, req.dbUser!.id)))
      .returning({ id: sessions.id });
    if (!updated) return res.status(404).json({ error: 'Session not found' });
    return res.json({ revoked: true });
  }
  const list = userSessionsMap.get(req.dbUser!.id) || [];
  const target = list.find((s) => s.id === id);
  if (!target) {
    return res.status(404).json({ error: 'Session not found' });
  }
  target.revoked = true;
  res.json({ revoked: true });
});

router.post('/sessions/revoke-others', requireAuth, async (req: AuthRequest, res) => {
  const currentKey = (req.headers['x-session-key'] as string) || '';
  if (isPostgresActive()) {
    await db
      .update(sessions)
      .set({ revoked: true })
      .where(
        and(
          eq(sessions.userId, req.dbUser!.id),
          currentKey ? ne(sessions.sessionKey, currentKey) : sql`true`
        )
      );
    return res.json({ revokedOthers: true });
  }
  const list = userSessionsMap.get(req.dbUser!.id) || [];
  for (const s of list) {
    if (s.sessionKey !== currentKey) {
      s.revoked = true;
    }
  }
  res.json({ revokedOthers: true });
});

router.post('/logout', requireAuth, async (req: AuthRequest, res) => {
  const sessionKey = req.headers['x-session-key'];
  if (typeof sessionKey === 'string' && sessionKey.trim()) {
    if (isPostgresActive()) {
      await db
        .update(sessions)
        .set({ revoked: true })
        .where(and(eq(sessions.userId, req.dbUser!.id), eq(sessions.sessionKey, sessionKey.trim())))
        .catch(() => {});
    } else {
      const list = userSessionsMap.get(req.dbUser!.id) || [];
      const target = list.find((s) => s.sessionKey === sessionKey);
      if (target) target.revoked = true;
    }
  }
  res.json({ loggedOut: true });
});

router.get('/export', requireAuth, async (req: AuthRequest, res) => {
  const userId = req.dbUser!.id;
  if (isPostgresActive()) {
    const [profileRow, userPosts, userApps, userCvs, userDocs, userNotifs] = await Promise.all([
      db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1).then((r) => r[0] || null),
      db.select().from(posts).where(eq(posts.authorId, userId)),
      db.select().from(jobApplications).where(eq(jobApplications.applicantId, userId)),
      db.select().from(cvDocuments).where(eq(cvDocuments.userId, userId)),
      db.select().from(aiDocuments).where(eq(aiDocuments.userId, userId)),
      db.select().from(notifications).where(eq(notifications.userId, userId)),
    ]);
    await recordAuditEvent({
      actorId: userId,
      action: 'auth.data.export',
      targetType: 'user',
      targetId: userId,
      ipAddress: getClientIp(req),
    });
    return res.json({
      exportedAt: new Date().toISOString(),
      account: req.dbUser!,
      profile: profileRow,
      posts: userPosts,
      applications: userApps,
      cvDocuments: userCvs.map((c) => ({ ...c, storageKey: undefined })),
      aiDocuments: userDocs,
      notifications: userNotifs,
    });
  }

  res.json({
    exportedAt: new Date().toISOString(),
    account: req.dbUser!,
  });
});

router.post('/mfa/setup', requireAuth, async (req: AuthRequest, res) => {
  const dbUser = req.dbUser!;
  const secret = generateTotpSecret();
  pendingMfaSecrets.set(dbUser.uid, { secret, exp: Date.now() + 15 * 60 * 1000 });
  const otpauthUri = buildOtpAuthUri(dbUser.email, secret);
  res.json({ secret, otpauthUri });
});

router.post('/mfa/verify', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    code: z.string().min(6).max(12),
    secret: z.string().min(10).max(64).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ error: 'Enter the 6-digit verification code from your authenticator app.' });
  }

  const dbUser = req.dbUser!;
  const pending = pendingMfaSecrets.get(dbUser.uid);
  const candidateSecret =
    (pending && pending.exp > Date.now() ? pending.secret : null) || parsed.data.secret || null;

  if (!candidateSecret) {
    return res.status(400).json({ error: 'Initialize 2FA setup before verifying a code.' });
  }

  if (!verifyTotpCode(candidateSecret, parsed.data.code)) {
    return res
      .status(400)
      .json({ error: 'Invalid verification code. Check your authenticator clock and try again.' });
  }

  pendingMfaSecrets.delete(dbUser.uid);
  activeMfaSecrets.set(dbUser.uid, candidateSecret);

  if (isPostgresActive()) {
    await db
      .update(users)
      .set({ mfaEnabled: true, mfaSecret: candidateSecret, updatedAt: new Date() })
      .where(eq(users.id, dbUser.id));

    const sessionKey =
      typeof req.headers['x-session-key'] === 'string' ? req.headers['x-session-key'].trim() : '';
    if (sessionKey) {
      await db
        .update(sessions)
        .set({ mfaVerified: true })
        .where(and(eq(sessions.userId, dbUser.id), eq(sessions.sessionKey, sessionKey)));
    }
    await recordAuditEvent({
      actorId: dbUser.id,
      action: 'auth.mfa.enabled',
      targetType: 'user',
      targetId: dbUser.id,
      ipAddress: getClientIp(req),
    });
  }

  res.json({ mfaEnabled: true });
});

router.post('/mfa/disable', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({ code: z.string().min(6).max(12) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ error: 'Enter your current 6-digit authenticator code to disable 2FA.' });
  }

  const dbUser = req.dbUser!;
  let secret = activeMfaSecrets.get(dbUser.uid) || null;
  if (isPostgresActive() && !secret) {
    const [row] = await db
      .select({ mfaSecret: users.mfaSecret })
      .from(users)
      .where(eq(users.id, dbUser.id))
      .limit(1);
    secret = row?.mfaSecret || null;
  }

  if (secret && !verifyTotpCode(secret, parsed.data.code)) {
    return res.status(400).json({ error: 'Invalid 6-digit authenticator code.' });
  }

  activeMfaSecrets.delete(dbUser.uid);
  pendingMfaSecrets.delete(dbUser.uid);

  if (isPostgresActive()) {
    await db
      .update(users)
      .set({ mfaEnabled: false, mfaSecret: null, updatedAt: new Date() })
      .where(eq(users.id, dbUser.id));
    await recordAuditEvent({
      actorId: dbUser.id,
      action: 'auth.mfa.disabled',
      targetType: 'user',
      targetId: dbUser.id,
      ipAddress: getClientIp(req),
    });
  }

  res.json({ mfaEnabled: false });
});

router.delete('/account', requireAuth, async (req: AuthRequest, res) => {
  const dbUser = req.dbUser!;
  userSessionsMap.delete(dbUser.id);
  pendingMfaSecrets.delete(dbUser.uid);
  activeMfaSecrets.delete(dbUser.uid);

  if (isPostgresActive()) {
    await recordAuditEvent({
      actorId: dbUser.id,
      action: 'auth.account.delete',
      targetType: 'user',
      targetId: dbUser.id,
      ipAddress: getClientIp(req),
    });
    await db.delete(users).where(eq(users.id, dbUser.id));
  }

  if (isSupabaseAdminConfigured()) {
    await getSupabaseAdmin().auth.admin.deleteUser(dbUser.uid).catch(() => {});
  }

  res.json({ deleted: true });
});

export default router;
