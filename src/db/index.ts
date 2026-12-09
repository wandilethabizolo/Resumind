import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export interface DatabaseConnectionInfo {
  configured: boolean;
  mode: 'database_url' | 'legacy_sql' | 'unconfigured';
  sslEnabled: boolean;
  poolingMode: 'transaction' | 'session' | 'direct' | 'unknown';
  targetHost: string | null;
  targetPort: number | null;
  databaseName: string | null;
  issues: string[];
}

export interface DatabaseConnectionTestResult {
  ok: boolean;
  configured: boolean;
  mode: DatabaseConnectionInfo['mode'];
  latencyMs?: number;
  error?: string;
}

const TRANSIENT_PG_CODES = new Set([
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08003',
  '08006',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
]);

function isTransientConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const message = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
  return (
    TRANSIENT_PG_CODES.has(code) ||
    /connection terminated unexpectedly|econnreset|etimedout|terminating connection due to administrator command|the database system is starting up/i.test(
      message
    )
  );
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('/')
  );
}

function resolveSslConfig(hostname: string, sslModeParam: string | null): PoolConfig['ssl'] {
  const envSsl = (process.env.DATABASE_SSL || '').trim().toLowerCase();
  const mode = (sslModeParam || '').trim().toLowerCase();

  if (envSsl === 'false' || mode === 'disable') {
    return false;
  }

  const requireSsl =
    envSsl === 'true' ||
    mode === 'require' ||
    mode === 'verify-ca' ||
    mode === 'verify-full' ||
    !isLocalHost(hostname);

  if (!requireSsl) {
    return false;
  }

  return {
    rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true',
  };
}

function buildPoolConfiguration(): {
  poolConfig: PoolConfig;
  info: DatabaseConnectionInfo;
} {
  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  const poolMax = Number(process.env.PG_POOL_MAX);
  const maxConnections = Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 10;

  if (databaseUrl) {
    try {
      const parsed = new URL(databaseUrl);
      const hostname = parsed.hostname;
      const port = parsed.port ? Number(parsed.port) : 5432;
      const databaseName = parsed.pathname.replace(/^\//, '') || 'postgres';
      const sslModeParam = parsed.searchParams.get('sslmode');
      const ssl = resolveSslConfig(hostname, sslModeParam);
      const isPoolerHost = hostname.includes('pooler.supabase.com');
      const poolingMode: DatabaseConnectionInfo['poolingMode'] =
        port === 6543
          ? 'transaction'
          : isPoolerHost
            ? 'session'
            : 'direct';

      return {
        poolConfig: {
          host: hostname,
          port,
          user: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password),
          database: databaseName,
          ssl,
          max: maxConnections,
          idleTimeoutMillis: 15000,
          connectionTimeoutMillis: 15000,
          keepAlive: true,
          keepAliveInitialDelayMillis: 10000,
          allowExitOnIdle: false,
        },
        info: {
          configured: Boolean(hostname && parsed.username),
          mode: 'database_url',
          sslEnabled: Boolean(ssl),
          poolingMode,
          targetHost: hostname || null,
          targetPort: Number.isFinite(port) ? port : null,
          databaseName: databaseName || null,
          issues: hostname ? [] : ['DATABASE_URL is missing a hostname.'],
        },
      };
    } catch {
      return {
        poolConfig: {
          max: maxConnections,
          idleTimeoutMillis: 15000,
          connectionTimeoutMillis: 15000,
        },
        info: {
          configured: false,
          mode: 'unconfigured',
          sslEnabled: false,
          poolingMode: 'unknown',
          targetHost: null,
          targetPort: null,
          databaseName: null,
          issues: ['DATABASE_URL is not a valid PostgreSQL connection URL.'],
        },
      };
    }
  }

  const sqlHost = (process.env.SQL_HOST || '').trim();
  const sqlUser = (process.env.SQL_USER || '').trim();
  const sqlPassword = process.env.SQL_PASSWORD || '';
  const sqlDbName = (process.env.SQL_DB_NAME || '').trim();

  if (sqlHost && sqlUser && sqlDbName) {
    const ssl = resolveSslConfig(sqlHost, null);
    return {
      poolConfig: {
        host: sqlHost,
        user: sqlUser,
        password: sqlPassword,
        database: sqlDbName,
        ssl,
        max: maxConnections,
        idleTimeoutMillis: 15000,
        connectionTimeoutMillis: 15000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10000,
      },
      info: {
        configured: true,
        mode: 'legacy_sql',
        sslEnabled: Boolean(ssl),
        poolingMode: 'direct',
        targetHost: sqlHost,
        targetPort: 5432,
        databaseName: sqlDbName,
        issues: ['DATABASE_URL is not set; using legacy SQL_* variables.'],
      },
    };
  }

  return {
    poolConfig: {
      max: maxConnections,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 15000,
    },
    info: {
      configured: false,
      mode: 'unconfigured',
      sslEnabled: false,
      poolingMode: 'unknown',
      targetHost: null,
      targetPort: null,
      databaseName: null,
      issues: ['DATABASE_URL is not set.'],
    },
  };
}

export function getDatabaseConnectionInfo(): DatabaseConnectionInfo {
  return buildPoolConfiguration().info;
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    const { poolConfig } = buildPoolConfiguration();
    global._postgresPool = new Pool(poolConfig);

    global._postgresPool.on('error', (err) => {
      if (isTransientConnectionError(err)) {
        // Pooler or remote database closed an idle connection; pg-pool evicts it automatically.
        console.warn('Idle SQL pool client disconnected; pool will reconnect on next query.');
        return;
      }
      console.error('Unexpected SQL pool error:', err instanceof Error ? err.message : String(err));
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

export async function testDatabaseConnection(): Promise<DatabaseConnectionTestResult> {
  const info = getDatabaseConnectionInfo();
  if (!info.configured) {
    return {
      ok: false,
      configured: false,
      mode: info.mode,
      error: info.issues.join(' ') || 'Database connection is not configured.',
    };
  }

  const startedAt = Date.now();
  try {
    await pool.query('SELECT 1 AS ok');
    return {
      ok: true,
      configured: true,
      mode: info.mode,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      mode: info.mode,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function closePool(): Promise<void> {
  if (global._postgresPool) {
    const activePool = global._postgresPool;
    global._postgresPool = undefined;
    await activePool.end();
  }
}

export async function runQuery<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isTransientConnectionError(error)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        return await fn();
      } catch (retryError) {
        console.error(
          `Database query failed after reconnect retry [${label}]:`,
          retryError instanceof Error ? retryError.message : String(retryError)
        );
        throw new Error('Database operation failed. Please try again later.', {
          cause: retryError,
        });
      }
    }
    console.error(`Database query failed [${label}]:`, error);
    throw new Error('Database operation failed. Please try again later.', {
      cause: error,
    });
  }
}

