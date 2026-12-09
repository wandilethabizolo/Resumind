import React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { ThemePreference, useTheme } from '../context/ThemeContext';

interface ThemeSwitcherProps {
  variant?: 'compact' | 'segmented';
  className?: string;
}

const OPTIONS: Array<{
  id: ThemePreference;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
];

export const ThemeSwitcher: React.FC<ThemeSwitcherProps> = ({
  variant = 'segmented',
  className = '',
}) => {
  const { preference, resolvedTheme, systemTheme, setPreference, cycleTheme } = useTheme();

  if (variant === 'compact') {
    const ActiveIcon =
      preference === 'system' ? Monitor : resolvedTheme === 'dark' ? Moon : Sun;
    const labelText =
      preference === 'system' ? 'Auto' : resolvedTheme === 'dark' ? 'Dark' : 'Light';
    const nextLabel =
      preference === 'system'
        ? 'Switch to Light theme'
        : preference === 'light'
          ? 'Switch to Dark theme'
          : 'Switch to System theme';

    return (
      <button
        type="button"
        onClick={cycleTheme}
        title={`${nextLabel} (Current: ${preference === 'system' ? `System · ${systemTheme}` : preference})`}
        aria-label={`${nextLabel}. Current theme: ${preference === 'system' ? `System (${systemTheme})` : preference}`}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F1F5F9] focus-visible:outline-2 focus-visible:outline-[#2563EB] dark:border-[#293548] dark:bg-[#151F30] dark:text-[#F1F5F9] dark:hover:bg-[#1C293E] dark:focus-visible:outline-[#60A5FA] whitespace-nowrap shrink-0 ${className}`}
      >
        <ActiveIcon className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
        <span>{labelText}</span>
      </button>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Theme preference"
      className={`grid grid-cols-3 gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-1 dark:border-[#293548] dark:bg-[#0B1220] ${className}`}
    >
      {OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const active = preference === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setPreference(opt.id)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#2563EB] dark:focus-visible:outline-[#60A5FA] ${
              active
                ? 'bg-white text-[#2563EB] shadow-xs dark:bg-[#151F30] dark:text-[#60A5FA]'
                : 'text-slate-600 hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-[#F1F5F9]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
};
