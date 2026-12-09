import { Request } from 'express';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { auditEvents } from '../../db/schema.ts';

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

export async function recordAuditEvent(params: {
  actorId: number | null;
  action: string;
  targetType?: string;
  targetId?: number | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
}): Promise<void> {
  if (getDatabaseConnectionInfo().mode !== 'database_url') {
    return;
  }
  try {
    await db.insert(auditEvents).values({
      actorId: params.actorId ?? null,
      action: params.action.slice(0, 160),
      targetType: (params.targetType || 'system').slice(0, 80),
      targetId: params.targetId ?? null,
      metadata: params.metadata || {},
      ipAddress: (params.ipAddress || '').slice(0, 120),
    });
  } catch (err) {
    console.warn(
      'Audit event persistence failed:',
      err instanceof Error ? err.message : String(err)
    );
  }
}
