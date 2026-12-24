import { useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const THEME_KEY = 'localrag.theme';
const listeners = new Set<() => void>();

function isPreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

function readStoredPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return isPreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved: ResolvedTheme =
    preference === 'dark' || (preference === 'system' && systemPrefersDark()) ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    document.documentElement.style.colorScheme = resolved;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    themeColor?.setAttribute('content', resolved === 'dark' ? '#0b101c' : '#4f46e5');
  }
  return resolved;
}

let preference: ThemePreference = readStoredPreference();
let resolved: ResolvedTheme = preference === 'dark' ? 'dark' : 'light';
let snapshot: { preference: ThemePreference; resolved: ResolvedTheme } = {
  preference,
  resolved,
};
let initialized = false;

function refreshSnapshot(): void {
  snapshot = { preference, resolved };
}

function emit(): void {
  for (const listener of listeners) listener();
}

/** Apply the saved theme before React renders. */
export function initTheme(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  preference = readStoredPreference();
  resolved = applyTheme(preference);
  refreshSnapshot();

  try {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener?.('change', () => {
      if (preference !== 'system') return;
      resolved = applyTheme(preference);
      refreshSnapshot();
      emit();
    });
  } catch {
    // System theme detection is optional.
  }

  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_KEY) return;
    preference = readStoredPreference();
    resolved = applyTheme(preference);
    refreshSnapshot();
    emit();
  });
}

export function getResolvedTheme(): ResolvedTheme {
  resolved = applyTheme(preference);
  refreshSnapshot();
  return resolved;
}

export function setThemePreference(next: ThemePreference): void {
  preference = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // The choice still applies for this session when storage is blocked.
  }
  resolved = applyTheme(preference);
  refreshSnapshot();
  emit();
}

/** Switch between explicit light and dark mode. */
export function toggleTheme(): void {
  setThemePreference(getResolvedTheme() === 'dark' ? 'light' : 'dark');
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getThemeSnapshot(): { preference: ThemePreference; resolved: ResolvedTheme } {
  return snapshot;
}

/** Read and change the current appearance preference. */
export function useTheme(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (next: ThemePreference) => void;
  toggle: () => void;
} {
  const state = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot);
  return {
    preference: state.preference,
    resolved: state.resolved,
    setPreference: setThemePreference,
    toggle: toggleTheme,
  };
}
