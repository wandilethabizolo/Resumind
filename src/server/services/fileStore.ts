import fs from 'fs';
import path from 'path';

export function resolveSafeDiskPath(baseDir: string, storageKey: string): string | null {
  if (!storageKey) return null;
  const safeName = path.basename(storageKey);
  if (!safeName || safeName === '.' || safeName === '..') return null;
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

export async function persistStoredFile(_params: {
  storageKey: string;
  scope: 'cv' | 'video';
  mimeType: string;
  buffer?: Buffer;
  filePath?: string;
}): Promise<void> {
  // Disk-backed storage in uploads/ without Cloud SQL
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
  return null;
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
}
