'use client';

import React, { useEffect, useState } from 'react';
import { Sun, Moon } from 'lucide-react';
import { useLocale } from 'next-intl';

import { WafiTheme, THEME_STORAGE_KEY, applyTheme } from '@/app/lib/theme';

const ThemeToggle: React.FC<{ className?: string }> = ({ className = '' }) => {
  const locale = useLocale();
  const isArabic = locale === 'ar';
  const [theme, setTheme] = useState<WafiTheme>('light');

  useEffect(() => {
    const current = document.documentElement.getAttribute('data-theme');
    setTheme(current === 'dark' ? 'dark' : 'light');
  }, []);

  const toggle = () => {
    const next: WafiTheme = theme === 'dark' ? 'light' : 'dark';
    const root = document.documentElement;
    root.classList.add('theme-switching');
    applyTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* storage blocked: theme still applies for this visit */
    }
    setTheme(next);
    window.setTimeout(() => root.classList.remove('theme-switching'), 600);
  };

  const isDark = theme === 'dark';
  const label = isDark
    ? isArabic ? 'التبديل إلى الوضع النهاري' : 'Switch to light mode'
    : isArabic ? 'التبديل إلى الوضع الليلي' : 'Switch to dark mode';

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      aria-pressed={isDark}
      data-wafi-theme-toggle=""
      className={`wafi-theme-toggle ${className}`}
      suppressHydrationWarning
    >
      <span className="wafi-theme-toggle__icon wafi-theme-toggle__sun" aria-hidden="true">
        <Sun size={20} strokeWidth={2.2} />
      </span>
      <span className="wafi-theme-toggle__icon wafi-theme-toggle__moon" aria-hidden="true">
        <Moon size={19} strokeWidth={2.2} />
      </span>
    </button>
  );
};

/** Keeps the admin dashboard in light mode even after client-side navigation from the store. */
export const ForceLightTheme: React.FC = () => {
  useEffect(() => {
    applyTheme('light');
  }, []);
  return null;
};

export default ThemeToggle;
