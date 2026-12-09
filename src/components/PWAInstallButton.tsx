import React, { useState } from 'react';
import { Download, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F1F5F9] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E] whitespace-nowrap shrink-0 transition-colors"
      >
        <Download className="h-3.5 w-3.5" />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F1F5F9] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E] whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          Install App
        </button>
        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1220]/60 p-4">
            <div className="w-full max-w-sm rounded-xl border border-[#E2E8F0] bg-white p-6 dark:border-[#293548] dark:bg-[#151F30]">
              <h3 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Install ResuMind on iOS
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                1. Tap the <strong>Share</strong> button in Safari.<br />
                2. Select <strong>Add to Home Screen</strong> to install ResuMind.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-lg bg-[#2563EB] py-2 text-sm font-medium text-white hover:bg-[#1D4ED8] dark:bg-[#60A5FA] dark:text-[#0B1220] dark:hover:bg-[#93C5FD]"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-16 left-4 z-50 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
      <WifiOff className="h-3.5 w-3.5" />
      <span>You are offline — viewing cached resources</span>
    </div>
  );
};
