import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { comments, jobs, posts, reports, users } from '../../db/schema.ts';
import { nextNumericId } from '../../shared/ids.ts';
import { AuthRequest, requireAuth, requireRole } from '../middleware/auth.ts';
import { getClientIp, recordAuditEvent } from '../services/audit.ts';

const router = Router();
const STAFF_ROLES = ['moderator', 'admin', 'superadmin'];

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

router.get('/', requireAuth, requireRole(STAFF_ROLES), async (_req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ reports: [] });
  }

  const rows = await db
    .select({
      report: reports,
      reporterName: users.fullName,
      reporterEmail: users.email,
    })
    .from(reports)
    .leftJoin(users, eq(users.id, reports.reporterId))
    .orderBy(desc(reports.createdAt))
    .limit(100);

  res.json({
    reports: rows.map((r) => ({
      ...r.report,
      reporterName: r.reporterName || `Member #${r.report.reporterId}`,
      reporterEmail: r.reporterEmail || '',
      createdAt: r.report.createdAt.toISOString(),
      updatedAt: r.report.updatedAt.toISOString(),
    })),
  });
});

router.post('/', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    targetType: z.enum(['post', 'comment', 'user', 'job', 'organization', 'message']),
    targetId: z.number().int().positive(),
    reason: z.string().min(3).max(200),
    details: z.string().max(2000).default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid report submission' });
  }

  if (!isPostgresActive()) {
    return res.status(201).json({
      report: {
        id: nextNumericId(),
        reporterId: req.dbUser!.id,
        ...parsed.data,
        status: 'open',
        createdAt: new Date().toISOString(),
      },
    });
  }

  const [created] = await db
    .insert(reports)
    .values({
      reporterId: req.dbUser!.id,
      targetType: parsed.data.targetType,
      targetId: parsed.data.targetId,
      reason: parsed.data.reason.trim(),
      details: parsed.data.details.trim(),
      status: 'open',
    })
    .returning();

  await recordAuditEvent({
    actorId: req.dbUser!.id,
    action: 'moderation.report.create',
    targetType: parsed.data.targetType,
    targetId: parsed.data.targetId,
    ipAddress: getClientIp(req),
  });

  res.status(201).json({
    report: {
      ...created,
      createdAt: created.createdAt.toISOString(),
    },
  });
});

router.patch('/:id', requireAuth, requireRole(STAFF_ROLES), async (req: AuthRequest, res) => {
  const reportId = Number(req.params.id);
  const schema = z.object({
    status: z.enum(['resolved', 'dismissed']),
    resolutionNotes: z.string().max(1000).default(''),
    hideContent: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(reportId) || reportId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid report moderation action' });
  }

  if (!isPostgresActive()) {
    return res.json({ report: { id: reportId, status: parsed.data.status } });
  }

  const [existing] = await db
    .select()
    .from(reports)
    .where(eq(reports.id, reportId))
    .limit(1);
  if (!existing) {
    return res.status(404).json({ error: 'Report not found' });
  }

  if (parsed.data.hideContent && parsed.data.status === 'resolved') {
    if (existing.targetType === 'post') {
      await db
        .update(posts)
        .set({ moderationStatus: 'removed', updatedAt: new Date() })
        .where(eq(posts.id, existing.targetId));
    } else if (existing.targetType === 'comment') {
      await db
        .update(comments)
        .set({ moderationStatus: 'removed', updatedAt: new Date() })
        .where(eq(comments.id, existing.targetId));
    } else if (existing.targetType === 'job') {
      await db
        .update(jobs)
        .set({ status: 'moderated', updatedAt: new Date() })
        .where(eq(jobs.id, existing.targetId));
    }
  }

  const [updated] = await db
    .update(reports)
    .set({
      status: parsed.data.status,
      resolutionNotes: parsed.data.resolutionNotes,
      reviewedById: req.dbUser!.id,
      updatedAt: new Date(),
    })
    .where(eq(reports.id, reportId))
    .returning();

  await recordAuditEvent({
    actorId: req.dbUser!.id,
    action: `moderation.report.${parsed.data.status}`,
    targetType: existing.targetType,
    targetId: existing.targetId,
    metadata: { reportId, hideContent: Boolean(parsed.data.hideContent) },
    ipAddress: getClientIp(req),
  });

  res.json({ report: updated });
});

export default router;
