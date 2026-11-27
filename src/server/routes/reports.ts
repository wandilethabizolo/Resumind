import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, runQuery } from '../../db/index.ts';
import { comments, jobs, posts, reports, users } from '../../db/schema.ts';
import { AuthRequest, requireAuth, requireRole } from '../middleware/auth.ts';
import { getClientIp, recordAuditEvent } from '../services/audit.ts';

const router = Router();
const STAFF_ROLES = ['moderator', 'admin', 'superadmin'];

router.get('/', requireAuth, requireRole(STAFF_ROLES), async (req: AuthRequest, res) => {
  const statusFilter =
    typeof req.query.status === 'string' && ['open', 'resolved', 'dismissed'].includes(req.query.status)
      ? req.query.status
      : undefined;

  const rows = await runQuery('reports.list', () =>
    db
      .select({
        report: reports,
        reporterName: users.fullName,
        reporterEmail: users.email,
      })
      .from(reports)
      .innerJoin(users, eq(reports.reporterId, users.id))
      .where(statusFilter ? eq(reports.status, statusFilter) : undefined)
      .orderBy(desc(reports.createdAt))
      .limit(100)
  );

  res.json({
    reports: rows.map((r) => ({
      ...r.report,
      reporterName: r.reporterName,
      reporterEmail: r.reporterEmail,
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

  const [created] = await runQuery('reports.create', () =>
    db
      .insert(reports)
      .values({
        reporterId: req.dbUser!.id,
        ...parsed.data,
      })
      .returning()
  );

  await recordAuditEvent({
    actorId: req.dbUser!.id,
    action: 'report.submitted',
    targetType: parsed.data.targetType,
    targetId: parsed.data.targetId,
    metadata: { reportId: created.id, reason: parsed.data.reason },
    ipAddress: getClientIp(req),
  });

  res.status(201).json({ report: created });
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

  const [existing] = await runQuery('reports.find', () =>
    db.select().from(reports).where(eq(reports.id, reportId)).limit(1)
  );
  if (!existing) {
    return res.status(404).json({ error: 'Report not found' });
  }

  if (parsed.data.hideContent && parsed.data.status === 'resolved') {
    if (existing.targetType === 'post') {
      await runQuery('reports.hidePost', () =>
        db.update(posts).set({ moderationStatus: 'removed' }).where(eq(posts.id, existing.targetId))
      );
    } else if (existing.targetType === 'comment') {
      await runQuery('reports.hideComment', () =>
        db
          .update(comments)
          .set({ moderationStatus: 'removed' })
          .where(eq(comments.id, existing.targetId))
      );
    } else if (existing.targetType === 'job') {
      await runQuery('reports.hideJob', () =>
        db.update(jobs).set({ status: 'moderated' }).where(eq(jobs.id, existing.targetId))
      );
    }
  }

  const [updated] = await runQuery('reports.moderate', () =>
    db
      .update(reports)
      .set({
        status: parsed.data.status,
        resolutionNotes: parsed.data.resolutionNotes.trim(),
        reviewedById: req.dbUser!.id,
        updatedAt: new Date(),
      })
      .where(eq(reports.id, reportId))
      .returning()
  );

  await recordAuditEvent({
    actorId: req.dbUser!.id,
    action: `report.${parsed.data.status}`,
    targetType: existing.targetType,
    targetId: existing.targetId,
    metadata: { reportId, hideContent: Boolean(parsed.data.hideContent) },
    ipAddress: getClientIp(req),
  });

  res.json({ report: updated });
});

export default router;
