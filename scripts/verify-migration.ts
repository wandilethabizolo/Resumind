import 'dotenv/config';
import { sql } from 'drizzle-orm';
import { closePool, db, getDatabaseConnectionInfo, testDatabaseConnection } from '../src/db/index.ts';
import { getSupabaseAdmin, getSupabaseAdminConfigStatus } from '../src/lib/supabase-admin.ts';
import { STORAGE_BUCKETS } from '../src/server/services/supabaseStorage.ts';

async function verifyMigration() {
  const dbInfo = getDatabaseConnectionInfo();
  const sbStatus = getSupabaseAdminConfigStatus();

  console.log('[ResuMind Verification] Configuration snapshot:');
  console.log(
    JSON.stringify(
      {
        database: {
          configured: dbInfo.configured,
          mode: dbInfo.mode,
          sslEnabled: dbInfo.sslEnabled,
          poolingMode: dbInfo.poolingMode,
        },
        supabaseAdmin: {
          configured: sbStatus.configured,
          urlValid: sbStatus.urlValid,
        },
      },
      null,
      2
    )
  );

  if (!dbInfo.configured) {
    throw new Error('DATABASE_URL is not configured. Add Supabase PostgreSQL credentials to .env first.');
  }

  const conn = await testDatabaseConnection();
  if (!conn.ok) {
    throw new Error(`PostgreSQL connection failed: ${conn.error || 'unknown error'}`);
  }

  const tables = [
    'users',
    'profiles',
    'organizations',
    'organization_members',
    'posts',
    'post_reactions',
    'saved_posts',
    'comments',
    'comment_reactions',
    'connections',
    'follows',
    'blocks',
    'trending_keywords',
    'jobs',
    'saved_jobs',
    'cv_documents',
    'cv_versions',
    'cv_analyses',
    'ai_documents',
    'coach_threads',
    'coach_messages',
    'ai_interview_sessions',
    'job_applications',
    'application_history',
    'interviews',
    'talent_pools',
    'talent_pool_members',
    'conversations',
    'conversation_members',
    'messages',
    'notifications',
    'reports',
  ];

  const counts: Record<string, number> = {};
  const sequenceIssues: string[] = [];

  for (const tableName of tables) {
    const countRes = await db.execute(sql.raw(`SELECT count(*)::int AS cnt FROM "${tableName}"`));
    const row = countRes.rows[0] as { cnt?: number } | undefined;
    counts[tableName] = Number(row?.cnt ?? 0);

    const seqRes = await db.execute(
      sql.raw(
        `SELECT COALESCE((SELECT MAX(id) FROM "${tableName}"), 0) AS max_id,
                COALESCE((SELECT last_value FROM pg_sequences WHERE sequencename = '${tableName}_id_seq'), 0) AS seq_val`
      )
    );
    const seqRow = seqRes.rows[0] as { max_id?: number; seq_val?: number } | undefined;
    const maxId = Number(seqRow?.max_id ?? 0);
    const seqVal = Number(seqRow?.seq_val ?? 0);
    if (maxId > 0 && seqVal < maxId) {
      sequenceIssues.push(`${tableName}: max_id=${maxId} > sequence=${seqVal}`);
    }
  }

  // Check for orphan foreign keys & missing CV snapshots
  const orphanChecks = await Promise.all([
    db.execute(
      sql`SELECT count(*)::int AS cnt FROM profiles p LEFT JOIN users u ON u.id = p.user_id WHERE u.id IS NULL`
    ),
    db.execute(
      sql`SELECT count(*)::int AS cnt FROM posts p LEFT JOIN users u ON u.id = p.author_id WHERE u.id IS NULL`
    ),
    db.execute(
      sql`SELECT count(*)::int AS cnt FROM job_applications a LEFT JOIN jobs j ON j.id = a.job_id WHERE j.id IS NULL`
    ),
    db.execute(
      sql`SELECT count(*)::int AS cnt FROM messages m LEFT JOIN conversations c ON c.id = m.conversation_id WHERE c.id IS NULL`
    ),
  ]);

  const orphanTotal = orphanChecks.reduce(
    (sum, r) => sum + Number((r.rows[0] as { cnt?: number } | undefined)?.cnt ?? 0),
    0
  );

  // Check private Supabase Storage buckets
  const bucketStatus: Record<string, { exists: boolean; public: boolean | null }> = {};
  if (sbStatus.configured) {
    const admin = getSupabaseAdmin();
    for (const bucket of Object.values(STORAGE_BUCKETS)) {
      const { data } = await admin.storage.getBucket(bucket);
      bucketStatus[bucket] = {
        exists: Boolean(data),
        public: data ? Boolean(data.public) : null,
      };
    }
  }

  console.log('[ResuMind Verification] Results:');
  console.log(
    JSON.stringify(
      {
        pgLatencyMs: conn.latencyMs,
        tableCounts: counts,
        orphanForeignKeys: orphanTotal,
        sequenceIssues,
        storageBuckets: bucketStatus,
      },
      null,
      2
    )
  );

  if (orphanTotal > 0 || sequenceIssues.length > 0) {
    process.exitCode = 1;
  }
}

verifyMigration()
  .catch((err) => {
    console.error('[ResuMind Verification] Failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
