import { createClient, type SupabaseClient } from '@supabase/supabase-js';

if (typeof window !== 'undefined') {
  throw new Error(
    'src/lib/supabase-admin.ts is server-only and must never be imported in browser code.'
  );
}

export interface SupabaseAdminConfigStatus {
  configured: boolean;
  urlValid: boolean;
  hasSecretKey: boolean;
  url: string | null;
  issues: string[];
}

declare global {
  var _supabaseAdminClient: SupabaseClient | undefined;
}

function readServerEnv(): { url: string; secretKey: string } {
  const url = typeof process !== 'undefined' ? (process.env.SUPABASE_URL || '').trim() : '';
  const secretKey =
    typeof process !== 'undefined' ? (process.env.SUPABASE_SECRET_KEY || '').trim() : '';
  return { url, secretKey };
}

function isValidHttpUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function getSupabaseAdminConfigStatus(): SupabaseAdminConfigStatus {
  const { url, secretKey } = readServerEnv();
  const issues: string[] = [];

  if (!url) {
    issues.push('SUPABASE_URL is not set.');
  } else if (!isValidHttpUrl(url)) {
    issues.push('SUPABASE_URL is not a valid http(s) URL.');
  }

  if (!secretKey) {
    issues.push('SUPABASE_SECRET_KEY is not set.');
  }

  const urlValid = isValidHttpUrl(url);
  const hasSecretKey = secretKey.length > 0;

  return {
    configured: urlValid && hasSecretKey,
    urlValid,
    hasSecretKey,
    url: urlValid ? url : null,
    issues,
  };
}

export function isSupabaseAdminConfigured(): boolean {
  return getSupabaseAdminConfigStatus().configured;
}

function createAdminSupabaseClient(): SupabaseClient | null {
  const status = getSupabaseAdminConfigStatus();
  if (!status.configured) {
    return null;
  }

  const { url, secretKey } = readServerEnv();
  return createClient(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

export function getSupabaseAdmin(): SupabaseClient {
  if (!global._supabaseAdminClient) {
    const client = createAdminSupabaseClient();
    if (!client) {
      const status = getSupabaseAdminConfigStatus();
      throw new Error(
        `Supabase admin client is not configured: ${status.issues.join(' ')}`
      );
    }
    global._supabaseAdminClient = client;
  }
  return global._supabaseAdminClient;
}

export const supabaseAdmin: SupabaseClient | null = (() => {
  if (!global._supabaseAdminClient) {
    global._supabaseAdminClient = createAdminSupabaseClient() ?? undefined;
  }
  return global._supabaseAdminClient ?? null;
})();
