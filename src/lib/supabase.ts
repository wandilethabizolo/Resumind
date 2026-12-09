import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseBrowserConfigStatus {
  configured: boolean;
  urlValid: boolean;
  hasPublishableKey: boolean;
  url: string | null;
  issues: string[];
}

function readBrowserEnv(): { url: string; publishableKey: string } {
  const rawUrl =
    typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_SUPABASE_URL : '';
  const rawKey =
    typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY : '';
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const publishableKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  return { url, publishableKey };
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

export function getSupabaseBrowserConfigStatus(): SupabaseBrowserConfigStatus {
  const { url, publishableKey } = readBrowserEnv();
  const issues: string[] = [];

  if (!url) {
    issues.push('VITE_SUPABASE_URL is not set.');
  } else if (!isValidHttpUrl(url)) {
    issues.push('VITE_SUPABASE_URL is not a valid http(s) URL.');
  }

  if (!publishableKey) {
    issues.push('VITE_SUPABASE_PUBLISHABLE_KEY is not set.');
  }

  const urlValid = isValidHttpUrl(url);
  const hasPublishableKey = publishableKey.length > 0;

  return {
    configured: urlValid && hasPublishableKey,
    urlValid,
    hasPublishableKey,
    url: urlValid ? url : null,
    issues,
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseBrowserConfigStatus().configured;
}

let cachedBrowserClient: SupabaseClient | null = null;

function createBrowserSupabaseClient(): SupabaseClient | null {
  const status = getSupabaseBrowserConfigStatus();
  if (!status.configured) {
    return null;
  }

  const { url, publishableKey } = readBrowserEnv();
  const isBrowser = typeof window !== 'undefined';

  return createClient(url, publishableKey, {
    auth: {
      persistSession: isBrowser,
      autoRefreshToken: isBrowser,
      detectSessionInUrl: isBrowser,
      storage: isBrowser ? window.localStorage : undefined,
      storageKey: 'resumind.supabase.auth',
    },
  });
}

export const supabase: SupabaseClient | null = (() => {
  cachedBrowserClient = createBrowserSupabaseClient();
  return cachedBrowserClient;
})();

export function getSupabaseClient(): SupabaseClient {
  if (!cachedBrowserClient) {
    cachedBrowserClient = createBrowserSupabaseClient();
  }
  if (!cachedBrowserClient) {
    const status = getSupabaseBrowserConfigStatus();
    throw new Error(
      `Supabase browser client is not configured: ${status.issues.join(' ')}`
    );
  }
  return cachedBrowserClient;
}
