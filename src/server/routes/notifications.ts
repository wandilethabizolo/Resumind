import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { notifications } from '../../db/schema.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';

const router = Router();

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

router.get('/', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ notifications: [] });
  }
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, req.dbUser!.id))
    .orderBy(desc(notifications.createdAt))
    .limit(60);

  res.json({
    notifications: rows.map((n) => ({
      ...n,
      createdAt: n.createdAt.toISOString(),
    })),
  });
});

router.post('/:id/read', requireAuth, async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid notification ID' });
  }
  if (isPostgresActive()) {
    await db
      .update(notifications)
      .set({ read: true })
      .where(and(eq(notifications.id, id), eq(notifications.userId, req.dbUser!.id)));
  }
  res.json({ read: true });
});

router.post('/read-all', requireAuth, async (req: AuthRequest, res) => {
  if (isPostgresActive()) {
    await db
      .update(notifications)
      .set({ read: true })
      .where(and(eq(notifications.userId, req.dbUser!.id), eq(notifications.read, false)));
  }
  res.json({ readAll: true });
});

export default router;
