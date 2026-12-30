import { describe, it, expect, beforeEach } from 'vitest';
import { themeManager, THEMES_LIST } from '../../src/features/theme/theme-manager';

describe('ThemeManager — 3 WCAG Themes (Dark, Light, Sepia) & Font Scale', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
      key: () => null,
      length: 0,
    };
  });

  it('exposes exactly 3 clean themes: dark, light, sepia', () => {
    expect(THEMES_LIST.map((t) => t.id)).toEqual(['dark', 'light', 'sepia']);
    expect(themeManager.isValidTheme('dark')).toBe(true);
    expect(themeManager.isValidTheme('light')).toBe(true);
    expect(themeManager.isValidTheme('sepia')).toBe(true);
    expect(themeManager.isValidTheme('cyberpunk')).toBe(false);
  });

  it('defaults to dark theme when localStorage is empty', () => {
    expect(themeManager.getSavedTheme()).toBe('dark');
  });

  it('migrates legacy saved themes safely to dark/light/sepia', () => {
    storage.set('omniquiz_theme', 'cyberpunk');
    expect(themeManager.getSavedTheme()).toBe('dark');

    storage.set('omniquiz_theme', 'academic');
    expect(themeManager.getSavedTheme()).toBe('light');

    storage.set('omniquiz_theme', 'sepia');
    expect(themeManager.getSavedTheme()).toBe('sepia');
  });

  it('persists theme changes and cycles dark -> light -> sepia -> dark', () => {
    themeManager.applyTheme('dark', false);
    expect(themeManager.getCurrentTheme()).toBe('dark');
    themeManager.cycleTheme();
    expect(themeManager.getCurrentTheme()).toBe('light');
    themeManager.cycleTheme();
    expect(themeManager.getCurrentTheme()).toBe('sepia');
    themeManager.cycleTheme();
    expect(themeManager.getCurrentTheme()).toBe('dark');
  });

  it('clamps EOS font scale between 85% and 135%', () => {
    themeManager.applyFontScale(100, false);
    expect(themeManager.adjustFontScale(1)).toBe(110);
    expect(themeManager.adjustFontScale(10)).toBe(135);
    expect(themeManager.adjustFontScale(-20)).toBe(85);
  });
});
