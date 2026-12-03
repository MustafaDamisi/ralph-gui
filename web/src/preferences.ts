/** Per-browser UI preferences: theme and keyboard shortcuts. */
import { useCallback, useEffect, useState } from 'react';

export type Theme = 'system' | 'light' | 'dark';
export const THEME_KEY = 'ralph.theme';

function readTheme(): Theme {
  try {
    const v = globalThis.localStorage?.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** Applies the theme as `data-theme` on <html> (no attribute = follow the OS). */
export function applyTheme(theme: Theme): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setThemeState] = useState<Theme>(readTheme);
  useEffect(() => applyTheme(theme), [theme]);
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    try {
      globalThis.localStorage?.setItem(THEME_KEY, t);
    } catch {
      // storage disabled: applies to this page only
    }
  }, []);
  return [theme, setTheme];
}

/** True when a key press happens while typing, so shortcuts must not fire. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export const SHORTCUTS: ReadonlyArray<{ keys: string; action: string }> = [
  { keys: 'Ctrl+Enter / ⌘+Enter', action: 'Run (Implement) or Create plan (Plan) on the current tab' },
  { keys: 'Esc', action: 'Close the open dialog' },
];

/**
 * Ctrl/Cmd+Enter clicks the visible tab's `[data-shortcut="run"]` button (when enabled).
 * Ignored while typing in an input, textarea, select or editable element.
 */
export function useShortcuts(tab: string): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || isTypingTarget(e.target)) return;
      const button = document.querySelector<HTMLButtonElement>(`#panel-${tab} [data-shortcut="run"]`);
      if (!button || button.disabled) return;
      e.preventDefault();
      button.click();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tab]);
}
