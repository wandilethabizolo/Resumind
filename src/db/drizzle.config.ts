import { defineConfig, type Config } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

type PgCredentials = Extract<Config, { dialect: 'postgresql' }>['dbCredentials'];

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('/')
  );
}

function resolveMigrationCredentials(): PgCredentials {
  // Prefer dedicated direct URL for migrations, falling back to runtime DATABASE_URL.
  const migrationUrl = (
    process.env.DIRECT_URL ||
    process.env.MIGRATION_DATABASE_URL ||
    process.env.DATABASE_URL ||
    ''
  ).trim();

  if (migrationUrl) {
    const parsed = new URL(migrationUrl);
    const hostname = parsed.hostname;
    const port = parsed.port ? Number(parsed.port) : 5432;
    const database = parsed.pathname.replace(/^\//, '') || 'postgres';
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    const envSsl = (process.env.DATABASE_SSL || '').trim().toLowerCase();
    const useSsl =
      envSsl !== 'false' &&
      sslMode !== 'disable' &&
      (envSsl === 'true' ||
        sslMode === 'require' ||
        sslMode === 'verify-ca' ||
        sslMode === 'verify-full' ||
        !isLocalHostname(hostname));

    return {
      host: hostname,
      port: Number.isFinite(port) ? port : 5432,
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database,
      ssl: useSsl
        ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true' }
        : false,
    };
  }

  const sqlHost = (process.env.SQL_HOST || '').trim();
  const sqlDbName = (process.env.SQL_DB_NAME || '').trim();
  const user = (process.env.SQL_ADMIN_USER || '').trim();
  const password = process.env.SQL_ADMIN_PASSWORD || '';

  if (sqlHost && sqlDbName && user && password) {
    return {
      host: sqlHost,
      user,
      password,
      database: sqlDbName,
      ssl: false,
    };
  }

  throw new Error(
    'Database migration credentials are not configured. Set DIRECT_URL or DATABASE_URL (or legacy SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER, SQL_ADMIN_PASSWORD).'
  );
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  entities: {
    roles: {
      provider: 'supabase',
    },
  },
  dbCredentials: resolveMigrationCredentials(),
  verbose: true,
});

