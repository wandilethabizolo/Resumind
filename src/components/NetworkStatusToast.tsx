import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Wifi, WifiOff, X } from 'lucide-react';

type ConnectionBannerState = 'hidden' | 'offline' | 'connected';

export const NetworkStatusToast: React.FC = () => {
  const [bannerState, setBannerState] = useState<ConnectionBannerState>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'hidden'
  );
  const [retrying, setRetrying] = useState(false);
  const wasDisconnectedRef = useRef(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const markDisconnected = useCallback(() => {
    clearHideTimer();
    wasDisconnectedRef.current = true;
    setBannerState('offline');
  }, []);

  const markConnected = useCallback(() => {
    if (!wasDisconnectedRef.current) return;
    wasDisconnectedRef.current = false;
    clearHideTimer();
    setBannerState('connected');
    hideTimerRef.current = window.setTimeout(() => {
      setBannerState('hidden');
      hideTimerRef.current = null;
    }, 4000);
  }, []);

  const checkHealth = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      markDisconnected();
      return false;
    }
    setRetrying(true);
    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 4000);
      const res = await fetch('/api/health', {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      }).finally(() => window.clearTimeout(timeoutId));
      if (res.ok) {
        markConnected();
        return true;
      }
      return false;
    } catch {
      markDisconnected();
      return false;
    } finally {
      setRetrying(false);
    }
  }, [markConnected, markDisconnected]);

  useEffect(() => {
    const onOffline = () => markDisconnected();
    const onOnline = () => {
      void checkHealth();
    };
    const onNetworkLost = () => markDisconnected();
    const onNetworkRestored = () => markConnected();

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    window.addEventListener('resumind:network-lost', onNetworkLost);
    window.addEventListener('resumind:network-restored', onNetworkRestored);

    return () => {
      clearHideTimer();
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('resumind:network-lost', onNetworkLost);
      window.removeEventListener('resumind:network-restored', onNetworkRestored);
    };
  }, [checkHealth, markConnected, markDisconnected]);

  useEffect(() => {
    if (bannerState !== 'offline') return;
    const interval = window.setInterval(() => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        void checkHealth();
      }
    }, 5000);
    return () => window.clearInterval(interval);
  }, [bannerState, checkHealth]);

  if (bannerState === 'hidden') return null;

  const isOffline = bannerState === 'offline';

  return (
    <div
      role="status"
      aria-live={isOffline ? 'assertive' : 'polite'}
      className="pointer-events-none fixed left-1/2 top-4 z-[100] w-max max-w-[calc(100vw-2rem)] -translate-x-1/2"
    >
      <div
        className={`pointer-events-auto flex items-center gap-2.5 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg backdrop-blur-sm transition-all ${
          isOffline
            ? 'border-red-300 bg-red-600 text-white dark:border-red-700 dark:bg-red-700'
            : 'border-blue-400 bg-[#2563EB] text-white dark:border-[#60A5FA] dark:bg-[#151F30] dark:text-[#F1F5F9]'
        }`}
      >
        {isOffline ? (
          <WifiOff className="h-4 w-4 shrink-0" />
        ) : (
          <Wifi className="h-4 w-4 shrink-0" />
        )}
        <span className="leading-snug">
          {isOffline
            ? 'Lost network connection — trying to reconnect...'
            : 'Connected — back online'}
        </span>

        {isOffline && (
          <button
            type="button"
            disabled={retrying}
            onClick={() => void checkHealth()}
            className="ml-1 inline-flex items-center gap-1 rounded-lg bg-white/20 px-2 py-1 text-[11px] font-semibold text-white hover:bg-white/30 disabled:opacity-60"
          >
            <RefreshCw className={`h-3 w-3 ${retrying ? 'animate-spin' : ''}`} />
            Retry
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            clearHideTimer();
            setBannerState('hidden');
          }}
          aria-label="Dismiss network status message"
          className="ml-0.5 rounded p-0.5 text-white/80 hover:bg-white/15 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
