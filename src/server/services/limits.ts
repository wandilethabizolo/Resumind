import { and, count, eq, gte, sum } from 'drizzle-orm';
import { db, runQuery } from '../../db/index.ts';
import { connections, cvDocuments } from '../../db/schema.ts';

export const USER_LIMITS = {
  MAX_CVS_PER_USER: 10,
  MAX_CV_TOTAL_BYTES: 50 * 1024 * 1024, // 50 MB total across CV vault
  MAX_CONNECTION_INVITES_PER_DAY: 30,
  MAX_ACTIVE_SESSIONS_PER_USER: 8,
} as const;

function createLimitError(message: string) {
  const err = new Error(message) as Error & { status?: number };
  err.status = 429;
  return err;
}

export async function enforceCvVaultQuota(userId: number, incomingBytes: number): Promise<void> {
  const [stats] = await runQuery('limits.cvVault', () =>
    db
      .select({
        totalCount: count(),
        totalBytes: sum(cvDocuments.fileSize),
      })
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId))
  );

  const currentCount = Number(stats?.totalCount ?? 0);
  const currentBytes = Number(stats?.totalBytes ?? 0);

  if (currentCount >= USER_LIMITS.MAX_CVS_PER_USER) {
    throw createLimitError(
      `CV vault limit reached (${USER_LIMITS.MAX_CVS_PER_USER} CVs max). Delete an older CV before uploading another.`
    );
  }
  if (currentBytes + incomingBytes > USER_LIMITS.MAX_CV_TOTAL_BYTES) {
    throw createLimitError(
      'CV storage quota reached (50 MB max across your vault). Delete an older CV to free space.'
    );
  }
}

export async function enforceDailyConnectionInviteLimit(userId: number): Promise<void> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [row] = await runQuery('limits.dailyInvites', () =>
    db
      .select({ total: count() })
      .from(connections)
      .where(and(eq(connections.requesterId, userId), gte(connections.createdAt, since)))
  );
  if (Number(row?.total ?? 0) >= USER_LIMITS.MAX_CONNECTION_INVITES_PER_DAY) {
    throw createLimitError(
      `Daily connection request limit reached (${USER_LIMITS.MAX_CONNECTION_INVITES_PER_DAY} invites per 24 hours).`
    );
  }
}
