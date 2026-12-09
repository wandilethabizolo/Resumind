import React, { useState } from 'react';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  wordmarkClassName?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoProps['size']>, string> = {
  sm: 'h-8 w-8 rounded-lg',
  md: 'h-9 w-9 rounded-lg',
  lg: 'h-12 w-12 rounded-xl',
};

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  showWordmark = false,
  wordmarkClassName = 'font-display text-lg font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9] whitespace-nowrap shrink-0',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <span className="inline-flex items-center gap-2.5 shrink-0">
      <span
        className={`relative inline-flex items-center justify-center overflow-hidden bg-[#2563EB] shadow-xs ring-1 ring-[#2563EB]/25 dark:ring-[#60A5FA]/35 shrink-0 ${SIZE_CLASSES[size]}`}
      >
        {!imgFailed ? (
          <img
            src="/assets/aistudio/ResuMind_Blue_Tech_Logo_5a75a15c.jpg"
            alt="ResuMind logo"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover object-[50%_58%] scale-[1.46]"
          />
        ) : (
          <span className="font-display text-sm font-bold text-white">R</span>
        )}
      </span>
      {showWordmark && <span className={wordmarkClassName}>ResuMind</span>}
    </span>
  );
};
