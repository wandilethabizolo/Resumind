import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  variant: ToastVariant;
  message: string;
}

interface ToastContextValue {
  showToast: (message: string, variant?: ToastVariant) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, variant: ToastVariant = 'info') => {
      const clean = message.trim();
      if (!clean) return;
      const id = nextIdRef.current++;
      setToasts((prev) => [...prev.slice(-3), { id, variant, message: clean }]);
      window.setTimeout(() => {
        dismiss(id);
      }, 4500);
    },
    [dismiss]
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      showToast,
      success: (msg: string) => showToast(msg, 'success'),
      error: (msg: string) => showToast(msg, 'error'),
      info: (msg: string) => showToast(msg, 'info'),
    }),
    [showToast]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="no-print pointer-events-none fixed bottom-20 right-4 z-[90] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2 sm:bottom-5"
        >
          {toasts.map((t) => {
            const styles =
              t.variant === 'success'
                ? 'border-emerald-300 bg-white text-[#0F172A] dark:border-emerald-700/70 dark:bg-[#151F30] dark:text-[#F1F5F9]'
                : t.variant === 'error'
                  ? 'border-red-300 bg-white text-[#0F172A] dark:border-red-700/70 dark:bg-[#151F30] dark:text-[#F1F5F9]'
                  : 'border-[#E2E8F0] bg-white text-[#0F172A] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9]';

            const icon =
              t.variant === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : t.variant === 'error' ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
              ) : (
                <Info className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
              );

            return (
              <div
                key={t.id}
                role="status"
                className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg transition-all ${styles}`}
              >
                <span className="mt-0.5">{icon}</span>
                <p className="min-w-0 flex-1 leading-relaxed">{t.message}</p>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  aria-label="Dismiss notification"
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-[#0F172A] dark:hover:bg-[#1C293E] dark:hover:text-[#F1F5F9]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      showToast: () => {},
      success: () => {},
      error: () => {},
      info: () => {},
    };
  }
  return ctx;
}
