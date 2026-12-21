import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  THEME_STORAGE_KEY,
  applyThemePreference,
  readThemePreference,
  resolveTheme,
  setThemePreference,
  subscribeThemeChange,
} from '../../src/web/theme';

function mockDom(systemDark = false) {
  const storage = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const metaAttrs = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();
  const mediaListeners = new Set<() => void>();
  let dark = systemDark;

  const win = {
    parent: undefined as unknown,
    location: { ancestorOrigins: [] as string[] },
    addEventListener: (type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event: Event) => {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
  };
  win.parent = win;

  vi.stubGlobal('window', win);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
  vi.stubGlobal('document', {
    documentElement: { dataset },
    querySelector: (selector: string) => selector === 'meta[name="theme-color"]'
      ? { setAttribute: (k: string, v: string) => { metaAttrs.set(k, v); } }
      : null,
  });
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return dark; },
    addEventListener: (_: string, fn: () => void) => { mediaListeners.add(fn); },
    removeEventListener: (_: string, fn: () => void) => { mediaListeners.delete(fn); },
  }));

  return {
    storage,
    dataset,
    metaAttrs,
    setSystemDark(next: boolean) {
      dark = next;
      for (const fn of mediaListeners) fn();
    },
  };
}

describe('theme preference', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to system and resolves against prefers-color-scheme', () => {
    const env = mockDom(false);
    expect(readThemePreference()).toBe('system');
    expect(resolveTheme('system')).toBe('light');
    expect(applyThemePreference('system')).toBe('light');
    expect(env.dataset.theme).toBeUndefined();
    expect(env.metaAttrs.get('content')).toBe('#f6f7f5');

    env.setSystemDark(true);
    expect(resolveTheme('system')).toBe('dark');
    expect(applyThemePreference('system')).toBe('dark');
    expect(env.metaAttrs.get('content')).toBe('#121614');
  });

  it('persists explicit light/dark choices and removes storage key for system', () => {
    const env = mockDom(false);
    const changes = vi.fn();
    const stop = subscribeThemeChange(changes);

    expect(setThemePreference('dark')).toBe('dark');
    expect(env.storage.get(THEME_STORAGE_KEY)).toBe('dark');
    expect(env.dataset.theme).toBe('dark');
    expect(env.metaAttrs.get('content')).toBe('#121614');
    expect(changes).toHaveBeenCalledTimes(1);

    expect(setThemePreference('light')).toBe('light');
    expect(env.storage.get(THEME_STORAGE_KEY)).toBe('light');
    expect(env.dataset.theme).toBe('light');
    expect(env.metaAttrs.get('content')).toBe('#f6f7f5');

    expect(setThemePreference('system')).toBe('light');
    expect(env.storage.has(THEME_STORAGE_KEY)).toBe(false);
    expect(env.dataset.theme).toBeUndefined();
    stop();
  });

  it('notifies subscribers when system appearance changes in system mode', () => {
    const env = mockDom(false);
    const changes = vi.fn();
    const stop = subscribeThemeChange(changes);
    env.setSystemDark(true);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(env.metaAttrs.get('content')).toBe('#121614');
    stop();
  });
});
