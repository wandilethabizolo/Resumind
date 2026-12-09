import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  isDark: boolean;
  systemTheme: ResolvedTheme;
  setPreference: (pref: ThemePreference) => void;
  cycleTheme: () => void;
}

const STORAGE_KEY = 'resumind_theme';

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readStoredPreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'system';
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readStoredPreference());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());

  const resolvedTheme: ResolvedTheme = preference === 'system' ? systemTheme : preference;
  const isDark = resolvedTheme === 'dark';

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const updateSystem = () => setSystemTheme(mediaQuery.matches ? 'dark' : 'light');
    updateSystem();

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', updateSystem);
      return () => mediaQuery.removeEventListener('change', updateSystem);
    }
    mediaQuery.addListener(updateSystem);
    return () => mediaQuery.removeListener(updateSystem);
  }, []);

  const applyDocumentTheme = useCallback((darkMode: boolean, animate: boolean) => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let timer: number | undefined;
    if (animate && !prefersReducedMotion) {
      root.classList.add('theme-transitioning');
      timer = window.setTimeout(() => {
        root.classList.remove('theme-transitioning');
      }, 240);
    }

    root.classList.toggle('dark', darkMode);
    root.dataset.theme = darkMode ? 'dark' : 'light';

    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) {
      metaThemeColor.setAttribute('content', darkMode ? '#0B1220' : '#2563EB');
    }

    return timer;
  }, []);

  useEffect(() => {
    const timer = applyDocumentTheme(isDark, false);
    return () => {
      if (timer) window.clearTimeout(timer);
    };
  }, [applyDocumentTheme, isDark]);

  const setPreference = useCallback(
    (next: ThemePreference) => {
      const nextResolved: ResolvedTheme = next === 'system' ? getSystemTheme() : next;
      applyDocumentTheme(nextResolved === 'dark', true);
      setPreferenceState(next);
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore storage errors
      }
    },
    [applyDocumentTheme]
  );

  const cycleTheme = useCallback(() => {
    const order: ThemePreference[] = ['system', 'light', 'dark'];
    const currentIdx = order.indexOf(preference);
    const next = order[(currentIdx + 1) % order.length];
    setPreference(next);
  }, [preference, setPreference]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      preference,
      resolvedTheme,
      isDark,
      systemTheme,
      setPreference,
      cycleTheme,
    }),
    [cycleTheme, isDark, preference, resolvedTheme, setPreference, systemTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      preference: 'system',
      resolvedTheme: 'light',
      isDark: false,
      systemTheme: 'light',
      setPreference: () => {},
      cycleTheme: () => {},
    };
  }
  return ctx;
}
