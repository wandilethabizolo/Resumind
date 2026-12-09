import { NextFunction, Request, Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { DecodedIdToken } from 'firebase-admin/auth';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { organizationMembers, profiles, sessions, users } from '../../db/schema.ts';
import { adminAuth } from '../../lib/firebase-admin.ts';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../../lib/supabase-admin.ts';
import { numericIdFromUid } from '../../shared/ids.ts';

export interface DbUser {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'user' | 'moderator' | 'admin' | 'superadmin';
  accountType: 'professional' | 'student' | 'recruiter' | 'company_admin';
  status: 'active' | 'suspended';
  mfaEnabled: boolean;
  emailVerified: boolean;
}

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  dbUser?: DbUser;
  orgMemberRole?: string;
}

interface VerifiedAuthIdentity {
  uid: string;
  email: string;
  fullName: string;
  emailVerified: boolean;
  accountType?: DbUser['accountType'];
  firebaseDecoded?: DecodedIdToken;
}

const BOOTSTRAPPED_ADMIN_EMAIL = (
  process.env.SUPERADMIN_EMAIL || 'wandilethabizolo@gmail.com'
).toLowerCase();

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

function normalizeRole(role?: string | null): DbUser['role'] {
  if (role === 'superadmin' || role === 'admin' || role === 'moderator') return role;
  return 'user';
}

function normalizeAccountType(t?: string | null): DbUser['accountType'] {
  if (t === 'student' || t === 'recruiter' || t === 'company_admin') return t;
  return 'professional';
}

export function buildUserFromToken(decoded: DecodedIdToken): DbUser {
  const email = (decoded.email || `${decoded.uid}@resumind.local`).toLowerCase();
  const fullName =
    (typeof decoded.name === 'string' && decoded.name.trim()) ||
    email.split('@')[0] ||
    'ResuMind Member';
  const isBootstrappedAdmin =
    email === BOOTSTRAPPED_ADMIN_EMAIL && Boolean(decoded.email_verified);

  return {
    id: numericIdFromUid(decoded.uid),
    uid: decoded.uid,
    email,
    fullName: fullName.slice(0, 120),
    role: isBootstrappedAdmin ? 'superadmin' : 'user',
    accountType: 'professional',
    status: 'active',
    mfaEnabled: false,
    emailVerified: Boolean(decoded.email_verified ?? false),
  };
}

export async function verifyBearerToken(token: string): Promise<VerifiedAuthIdentity> {
  if (isSupabaseAdminConfigured()) {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      const msg = error?.message || 'Invalid or expired authentication token';
      const isExpired = /expired|jwt/i.test(msg);
      const err = new Error(msg) as Error & { code?: string };
      err.code = isExpired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
      throw err;
    }

    const sbUser = data.user;
    const email = (sbUser.email || `${sbUser.id}@resumind.local`).toLowerCase();
    const metaName =
      (sbUser.user_metadata?.full_name as string | undefined) ||
      (sbUser.user_metadata?.name as string | undefined) ||
      '';
    const fullName = (metaName.trim() || email.split('@')[0] || 'ResuMind Member').slice(0, 120);
    const emailVerified = Boolean(sbUser.email_confirmed_at || sbUser.confirmed_at);

    const metaAccountType =
      typeof sbUser.user_metadata?.account_type === 'string'
        ? normalizeAccountType(sbUser.user_metadata.account_type)
        : undefined;

    return {
      uid: sbUser.id,
      email,
      fullName,
      emailVerified,
      accountType: metaAccountType,
    };
  }

  // Transitional fallback when Supabase backend keys are not configured yet
  const decoded = await adminAuth.verifyIdToken(token);
  const built = buildUserFromToken(decoded);
  return {
    uid: built.uid,
    email: built.email,
    fullName: built.fullName,
    emailVerified: built.emailVerified,
    firebaseDecoded: decoded,
  };
}

export async function resolveOrSyncDbUser(
  identity: VerifiedAuthIdentity,
  requestedAccountType?: DbUser['accountType']
): Promise<DbUser> {
  const isBootstrappedAdmin =
    identity.email === BOOTSTRAPPED_ADMIN_EMAIL && identity.emailVerified;
  const resolvedInitialAccountType = normalizeAccountType(
    requestedAccountType || identity.accountType
  );

  if (!isPostgresActive()) {
    return {
      id: numericIdFromUid(identity.uid),
      uid: identity.uid,
      email: identity.email,
      fullName: identity.fullName,
      role: isBootstrappedAdmin ? 'superadmin' : 'user',
      accountType: resolvedInitialAccountType,
      status: 'active',
      mfaEnabled: false,
      emailVerified: identity.emailVerified,
    };
  }

  // 1. Lookup by UID
  let existing = await db
    .select()
    .from(users)
    .where(eq(users.uid, identity.uid))
    .limit(1)
    .then((rows) => rows[0]);

  // 2. Email-match relinking (preserves numeric ID when migrating Firebase UID -> Supabase UUID)
  if (!existing && identity.email) {
    existing = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = lower(${identity.email})`)
      .limit(1)
      .then((rows) => rows[0]);

    if (existing) {
      const nextRole =
        isBootstrappedAdmin && existing.role !== 'superadmin'
          ? 'superadmin'
          : normalizeRole(existing.role);
      const [updated] = await db
        .update(users)
        .set({
          uid: identity.uid,
          role: nextRole,
          emailVerified: existing.emailVerified || identity.emailVerified,
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing.id))
        .returning();
      if (updated) existing = updated;
    }
  }

  // 3. Provision brand-new user + default profile
  if (!existing) {
    const [created] = await db
      .insert(users)
      .values({
        uid: identity.uid,
        email: identity.email,
        fullName: identity.fullName,
        role: isBootstrappedAdmin ? 'superadmin' : 'user',
        accountType: resolvedInitialAccountType,
        status: 'active',
        mfaEnabled: false,
        emailVerified: identity.emailVerified,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          emailVerified: identity.emailVerified,
          updatedAt: new Date(),
        },
      })
      .returning();

    existing = created;

    await db
      .insert(profiles)
      .values({
        userId: existing.id,
        headline: 'Professional on ResuMind',
        location: 'Mbabane',
        country: 'Eswatini',
        contactEmail: existing.email,
      })
      .onConflictDoNothing();
  } else if (isBootstrappedAdmin && existing.role !== 'superadmin') {
    const [promoted] = await db
      .update(users)
      .set({ role: 'superadmin', updatedAt: new Date() })
      .where(eq(users.id, existing.id))
      .returning();
    if (promoted) existing = promoted;
  }

  return {
    id: existing.id,
    uid: existing.uid,
    email: existing.email,
    fullName: existing.fullName,
    role: normalizeRole(existing.role),
    accountType: normalizeAccountType(existing.accountType),
    status: existing.status === 'suspended' ? 'suspended' : 'active',
    mfaEnabled: Boolean(existing.mfaEnabled),
    emailVerified: Boolean(existing.emailVerified),
  };
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  let identity: VerifiedAuthIdentity;
  try {
    identity = await verifyBearerToken(token);
  } catch (error) {
    const code =
      typeof error === 'object' && error && 'code' in error
        ? String((error as { code?: string }).code)
        : '';
    if (code === 'auth/id-token-expired' || code === 'TOKEN_EXPIRED') {
      return res.status(401).json({
        error: 'Authentication token expired',
        code: 'TOKEN_EXPIRED',
      });
    }
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  }

  try {
    const dbUser = await resolveOrSyncDbUser(identity);
    if (dbUser.status !== 'active') {
      return res.status(403).json({
        error: 'Your account has been suspended. Contact ResuMind support for assistance.',
      });
    }

    const sessionKeyHeader = req.headers['x-session-key'];
    const sessionKey = typeof sessionKeyHeader === 'string' ? sessionKeyHeader.trim() : '';
    const skipSessionCheck =
      req.originalUrl.startsWith('/api/auth/session') && req.method === 'POST';

    if (sessionKey && !skipSessionCheck && isPostgresActive()) {
      const [sess] = await db
        .select({
          id: sessions.id,
          revoked: sessions.revoked,
          expiresAt: sessions.expiresAt,
        })
        .from(sessions)
        .where(and(eq(sessions.sessionKey, sessionKey), eq(sessions.userId, dbUser.id)))
        .limit(1);

      if (sess && (sess.revoked || sess.expiresAt <= new Date())) {
        return res.status(401).json({
          error: 'Session has been revoked or expired. Please sign in again.',
          code: 'SESSION_REVOKED',
        });
      }
    }

    req.firebaseUser = identity.firebaseDecoded;
    req.dbUser = dbUser;
    next();
  } catch (err) {
    console.error('Auth resolution error:', err);
    return res.status(500).json({ error: 'Authentication service temporarily unavailable' });
  }
}

export async function optionalAuth(req: AuthRequest, _res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return next();
  try {
    const identity = await verifyBearerToken(token);
    const dbUser = await resolveOrSyncDbUser(identity);
    if (dbUser.status === 'active') {
      req.firebaseUser = identity.firebaseDecoded;
      req.dbUser = dbUser;
    }
  } catch {
    // Ignore invalid optional token and proceed anonymously
  }
  next();
}

export function requireRole(allowedRoles: string[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.dbUser) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!allowedRoles.includes(req.dbUser.role)) {
      return res.status(403).json({ error: 'Insufficient platform permissions' });
    }
    next();
  };
}

export function requireOrgRole(allowedOrgRoles: string[]) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.dbUser) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const orgId = Number(req.params.id || req.params.orgId || req.body?.organizationId);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }

    if (isPostgresActive()) {
      const [member] = await db
        .select({
          role: organizationMembers.role,
          status: organizationMembers.status,
        })
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, orgId),
            eq(organizationMembers.userId, req.dbUser.id),
            eq(organizationMembers.status, 'active')
          )
        )
        .limit(1);

      if (!member) {
        return res.status(403).json({ error: 'You are not an active member of this organization.' });
      }
      if (!allowedOrgRoles.includes(member.role)) {
        return res.status(403).json({ error: 'Insufficient organization permissions for this action.' });
      }
      req.orgMemberRole = member.role;
    }

    next();
  };
}
