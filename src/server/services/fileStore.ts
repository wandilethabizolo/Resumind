import fs from 'fs';
import path from 'path';
import { and, eq } from 'drizzle-orm';
import { db, runQuery } from '../../db/index.ts';
import { storedFiles } from '../../db/schema.ts';

const MAX_DB_PERSIST_BYTES = 24 * 1024 * 1024; // 24 MB safe PostgreSQL base64 payload limit

export function resolveSafeDiskPath(baseDir: string, storageKey: string): string | null {
  if (!storageKey) return null;
  const safeName = path.basename(storageKey);
  if (!safeName || safeName === '.' || safeName === '..') return null;
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

export async function persistStoredFile(params: {
  storageKey: string;
  scope: 'cv' | 'video';
  mimeType: string;
  buffer?: Buffer;
  filePath?: string;
}): Promise<void> {
  const safeKey = path.basename(params.storageKey);
  if (!safeKey) return;

  let buf = params.buffer;
  if (!buf && params.filePath && fs.existsSync(params.filePath)) {
    const stat = await fs.promises.stat(params.filePath);
    if (stat.size > MAX_DB_PERSIST_BYTES) {
      return;
    }
    buf = await fs.promises.readFile(params.filePath);
  }
  if (!buf || buf.length > MAX_DB_PERSIST_BYTES) return;

  const dataBase64 = buf.toString('base64');
  await runQuery('storage.persistFile', () =>
    db
      .insert(storedFiles)
      .values({
        storageKey: safeKey,
        scope: params.scope,
        mimeType: params.mimeType || 'application/octet-stream',
        byteSize: buf.length,
        dataBase64,
      })
      .onConflictDoUpdate({
        target: storedFiles.storageKey,
        set: {
          mimeType: params.mimeType || 'application/octet-stream',
          byteSize: buf.length,
          dataBase64,
        },
      })
  );
}

export async function hydrateStoredFileToDisk(params: {
  storageKey: string;
  scope: 'cv' | 'video';
  diskDir: string;
}): Promise<{ filePath: string; mimeType: string } | null> {
  const resolved = resolveSafeDiskPath(params.diskDir, params.storageKey);
  if (!resolved) return null;

  if (fs.existsSync(resolved)) {
    return { filePath: resolved, mimeType: 'application/octet-stream' };
  }

  const safeKey = path.basename(params.storageKey);
  const [row] = await runQuery('storage.fetchFile', () =>
    db
      .select()
      .from(storedFiles)
      .where(and(eq(storedFiles.storageKey, safeKey), eq(storedFiles.scope, params.scope)))
      .limit(1)
  );

  if (!row || !row.dataBase64) return null;

  await fs.promises.mkdir(params.diskDir, { recursive: true });
  const buf = Buffer.from(row.dataBase64, 'base64');
  await fs.promises.writeFile(resolved, buf);
  return { filePath: resolved, mimeType: row.mimeType };
}

export async function removeStoredFile(params: {
  storageKey: string;
  diskDir: string;
}): Promise<void> {
  const resolved = resolveSafeDiskPath(params.diskDir, params.storageKey);
  if (resolved && fs.existsSync(resolved)) {
    try {
      await fs.promises.unlink(resolved);
    } catch {
      // ignore disk cleanup failure
    }
  }

  const safeKey = path.basename(params.storageKey || '');
  if (safeKey) {
    await runQuery('storage.deleteFile', () =>
      db.delete(storedFiles).where(eq(storedFiles.storageKey, safeKey))
    ).catch(() => {});
  }
}
