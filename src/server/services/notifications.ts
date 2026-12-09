import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { notifications } from '../../db/schema.ts';
import { emitToUser } from '../socket.ts';

export async function createNotification(params: {
  userId: number;
  actorId?: number | null;
  type: string;
  title: string;
  body?: string;
  linkTab?: string;
  entityId?: number | null;
}): Promise<void> {
  if (params.actorId && params.actorId === params.userId) return;

  let persistedId: number | undefined;
  let createdAt: string = new Date().toISOString();

  if (getDatabaseConnectionInfo().mode === 'database_url') {
    try {
      const [inserted] = await db
        .insert(notifications)
        .values({
          userId: params.userId,
          actorId: params.actorId ?? null,
          type: params.type,
          title: params.title.slice(0, 240),
          body: (params.body || '').slice(0, 1000),
          linkTab: params.linkTab || 'home',
          entityId: params.entityId ?? null,
          read: false,
        })
        .returning({ id: notifications.id, createdAt: notifications.createdAt });

      if (inserted) {
        persistedId = inserted.id;
        createdAt = inserted.createdAt.toISOString();
      }
    } catch (err) {
      console.warn(
        'Notification persistence failed:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  emitToUser(params.userId, 'notification:new', {
    id: persistedId,
    ...params,
    createdAt,
  });
}
