import { useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'axon-theme-preference';
const THEME_CHANGE_EVENT = 'axon-theme-change';
const LIGHT_THEME_COLOR = '#f6f7f5';
const DARK_THEME_COLOR = '#121614';

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function readThemePreference(): ThemePreference {
  try {
    const raw = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

export function prefersSystemDark(): boolean {
  try {
    return Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference;
  return prefersSystemDark() ? 'dark' : 'light';
}

export function syncExtensionTheme(preference: ThemePreference): void {
  try {
    if (typeof window === 'undefined' || window.parent === window) return;
    const origin = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins?.[0];
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')) return;
    window.parent.postMessage({ type: 'axon-theme', preference }, origin);
  } catch {
    // Ignore cross-origin frame access errors outside extension host.
  }
}

export function applyThemePreference(
  preference: ThemePreference,
  options?: { syncExtension?: boolean; notify?: boolean },
): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    const prev = root.dataset.theme ?? '';
    const next = preference === 'light' || preference === 'dark' ? preference : '';
    const changed = prev !== next;
    if (changed && root.classList) root.classList.add('theme-switching');
    if (next) root.dataset.theme = next;
    else delete root.dataset.theme;
    if (changed && root.classList) {
      void root.offsetHeight;
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => root.classList.remove('theme-switching'));
      else root.classList.remove('theme-switching');
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
  }
  if (options?.syncExtension) syncExtensionTheme(preference);
  if (options?.notify !== false && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { preference, resolved } }));
  }
  return resolved;
}

export function setThemePreference(preference: ThemePreference): ResolvedTheme {
  try {
    if (preference === 'system') globalThis.localStorage?.removeItem(THEME_STORAGE_KEY);
    else globalThis.localStorage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Allow session-only switching when storage is unavailable.
  }
  return applyThemePreference(preference, { syncExtension: true, notify: true });
}

export function subscribeThemeChange(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onEvent = () => listener();
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    applyThemePreference(readThemePreference(), { syncExtension: true, notify: false });
    listener();
  };
  window.addEventListener(THEME_CHANGE_EVENT, onEvent);
  window.addEventListener('storage', onStorage);
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  const onMedia = () => {
    if (readThemePreference() === 'system') applyThemePreference('system', { syncExtension: false, notify: false });
    listener();
  };
  media?.addEventListener?.('change', onMedia);
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onEvent);
    window.removeEventListener('storage', onStorage);
    media?.removeEventListener?.('change', onMedia);
  };
}

let initialized = false;
export function initThemeSync(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  applyThemePreference(readThemePreference(), { syncExtension: true, notify: false });
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    applyThemePreference(readThemePreference(), { syncExtension: true, notify: true });
  });
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change', () => {
    if (readThemePreference() === 'system') {
      applyThemePreference('system', { syncExtension: false, notify: true });
    }
  });
}

export function useThemePreference() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readThemePreference());
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(readThemePreference()));
  useEffect(() => {
    return subscribeThemeChange(() => {
      const next = readThemePreference();
      setPreferenceState(next);
      setResolved(resolveTheme(next));
    });
  }, []);
  const setPreference = (next: ThemePreference) => {
    const nextResolved = setThemePreference(next);
    setPreferenceState(next);
    setResolved(nextResolved);
  };
  return { preference, resolved, setPreference };
}
