// Shared light/dark theme helpers (safe to import from server and client code)

export type WafiTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'wafi-theme';

// Browser bar color for each theme
export const THEME_META_COLOR: Record<WafiTheme, string> = {
  light: '#064a3c',
  dark: '#07110e',
};

export function applyTheme(theme: WafiTheme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_META_COLOR[theme]);
}

/**
 * Runs before React hydrates (inlined in <head>) so the saved theme is applied
 * on first paint with no flash. Dashboard pages always stay light.
 */
export const themeInitScript = `(function(){try{var k='${THEME_STORAGE_KEY}';var t=localStorage.getItem(k);if(t!=='dark'&&t!=='light'){t='light';}if(location.pathname.indexOf('/dashboard')!==-1){t='light';}var d=document.documentElement;d.setAttribute('data-theme',t);if(t==='dark'){d.classList.add('dark');}d.style.colorScheme=t;var m=document.querySelector('meta[name="theme-color"]');if(m){m.setAttribute('content',t==='dark'?'${THEME_META_COLOR.dark}':'${THEME_META_COLOR.light}');}}catch(e){}})();`;

