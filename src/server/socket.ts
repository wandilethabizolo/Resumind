import { Server as HttpServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { and, eq } from 'drizzle-orm';
import { db, getDatabaseConnectionInfo } from '../db/index.ts';
import { conversationMembers, organizationMembers } from '../db/schema.ts';
import { resolveOrSyncDbUser, verifyBearerToken } from './middleware/auth.ts';

let ioInstance: SocketIOServer | null = null;

export function initializeSocketServer(httpServer: HttpServer, allowedOrigins: string[]) {
  ioInstance = new SocketIOServer(httpServer, {
    destroyUpgrade: false,
    cors: {
      origin: allowedOrigins.length ? allowedOrigins : true,
      credentials: true,
    },
  });

  ioInstance.use(async (socket, next) => {
    try {
      const token =
        (socket.handshake.auth?.token as string | undefined) ||
        (socket.handshake.headers.authorization?.replace('Bearer ', '') ?? '');

      if (!token) {
        return next(new Error('Authentication token required'));
      }

      const identity = await verifyBearerToken(token);
      const dbUser = await resolveOrSyncDbUser(identity);
      if (dbUser.status !== 'active') {
        return next(new Error('Account suspended'));
      }

      socket.data.userId = dbUser.id;
      socket.data.uid = dbUser.uid;
      next();
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code?: string }).code) : '';
      if (code === 'auth/id-token-expired' || code === 'TOKEN_EXPIRED') {
        return next(new Error('TOKEN_EXPIRED'));
      }
      console.warn(
        'Socket auth rejected:',
        code || (err instanceof Error ? err.message : 'unknown error')
      );
      next(new Error('Invalid authentication token'));
    }
  });

  ioInstance.on('connection', (socket) => {
    const userId = socket.data.userId as number;
    socket.join(`user:${userId}`);

    socket.on(
      'conversation:join',
      async (conversationId: number, ack?: (ok: boolean) => void) => {
        if (!Number.isInteger(conversationId) || conversationId <= 0) {
          ack?.(false);
          return;
        }
        if (getDatabaseConnectionInfo().mode === 'database_url') {
          try {
            const [member] = await db
              .select({ id: conversationMembers.id })
              .from(conversationMembers)
              .where(
                and(
                  eq(conversationMembers.conversationId, conversationId),
                  eq(conversationMembers.userId, userId)
                )
              )
              .limit(1);
            if (!member) {
              ack?.(false);
              return;
            }
          } catch {
            ack?.(false);
            return;
          }
        }
        socket.join(`conversation:${conversationId}`);
        ack?.(true);
      }
    );

    socket.on('conversation:leave', (conversationId: number) => {
      if (Number.isInteger(conversationId) && conversationId > 0) {
        socket.leave(`conversation:${conversationId}`);
      }
    });

    socket.on(
      'conversation:typing',
      async (payload: { conversationId?: number; isTyping?: boolean }) => {
        const conversationId = Number(payload?.conversationId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) return;

        const room = `conversation:${conversationId}`;
        if (!socket.rooms.has(room)) {
          if (getDatabaseConnectionInfo().mode === 'database_url') {
            const [member] = await db
              .select({ id: conversationMembers.id })
              .from(conversationMembers)
              .where(
                and(
                  eq(conversationMembers.conversationId, conversationId),
                  eq(conversationMembers.userId, userId)
                )
              )
              .limit(1)
              .catch(() => []);
            if (!member) return;
          }
          socket.join(room);
        }

        socket.to(room).emit('conversation:typing', {
          conversationId,
          userId,
          isTyping: Boolean(payload?.isTyping),
        });
      }
    );

    socket.on(
      'organization:join',
      async (organizationId: number, ack?: (ok: boolean) => void) => {
        if (!Number.isInteger(organizationId) || organizationId <= 0) {
          ack?.(false);
          return;
        }
        if (getDatabaseConnectionInfo().mode === 'database_url') {
          const [member] = await db
            .select({ id: organizationMembers.id })
            .from(organizationMembers)
            .where(
              and(
                eq(organizationMembers.organizationId, organizationId),
                eq(organizationMembers.userId, userId),
                eq(organizationMembers.status, 'active')
              )
            )
            .limit(1)
            .catch(() => []);
          if (!member) {
            ack?.(false);
            return;
          }
        }
        socket.join(`org:${organizationId}`);
        ack?.(true);
      }
    );
  });

  return ioInstance;
}

export function emitToUser(userId: number, event: string, payload: unknown) {
  ioInstance?.to(`user:${userId}`).emit(event, payload);
}

export function emitToConversation(conversationId: number, event: string, payload: unknown) {
  ioInstance?.to(`conversation:${conversationId}`).emit(event, payload);
}

export function emitToOrganization(organizationId: number, event: string, payload: unknown) {
  ioInstance?.to(`org:${organizationId}`).emit(event, payload);
}

export function emitToAll(event: string, payload: unknown) {
  ioInstance?.emit(event, payload);
}
