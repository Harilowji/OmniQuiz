/**
 * src/features/theme/theme-manager.ts
 * Clean, WCAG >= 4.5:1 3-Theme Manager (Dark default, Light EOS, Sepia) + Font Scale & Toasts.
 */

export type ThemeId = 'dark' | 'light' | 'sepia';

export interface ThemeConfig {
  id: ThemeId;
  name: string;
  subtitle: string;
  icon: string;
  metaThemeColor: string;
}

export const THEMES_LIST: ThemeConfig[] = [
  {
    id: 'dark',
    name: 'Dark',
    subtitle: 'Dịu mắt (Mặc định)',
    icon: '🌙',
    metaThemeColor: '#0f172a',
  },
  {
    id: 'light',
    name: 'Light',
    subtitle: 'Chuẩn EOS sáng',
    icon: '☀️',
    metaThemeColor: '#f8fafc',
  },
  {
    id: 'sepia',
    name: 'Sepia',
    subtitle: 'Đọc lâu không mỏi',
    icon: '📜',
    metaThemeColor: '#f5efe6',
  },
];

export const DEFAULT_THEME_CONFIG: ThemeConfig = THEMES_LIST[0]!;

export function getThemeConfig(id: ThemeId): ThemeConfig {
  return THEMES_LIST.find((t) => t.id === id) ?? DEFAULT_THEME_CONFIG;
}

const LEGACY_THEME_MAP: Record<string, ThemeId> = {
  dark: 'dark',
  cyberpunk: 'dark',
  emerald: 'dark',
  minimalist: 'dark',
  light: 'light',
  academic: 'light',
  playful: 'light',
  sepia: 'sepia',
};

const FONT_SCALE_MIN = 85;
const FONT_SCALE_MAX = 135;
const FONT_SCALE_STEP = 10;

class ThemeManager {
  private currentTheme: ThemeId = 'dark';
  private fontScalePercent = 100;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private bound = false;

  public init(): void {
    const savedTheme = this.getSavedTheme();
    this.applyTheme(savedTheme, false);

    const savedScale = this.getSavedFontScale();
    this.applyFontScale(savedScale, false);

    if (this.bound) return;
    this.bound = true;

    document.getElementById('btn-quick-theme')?.addEventListener('click', () => {
      this.cycleTheme();
    });

    document.querySelectorAll<HTMLElement>('[data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const theme = btn.getAttribute('data-theme-choice') as ThemeId;
        if (this.isValidTheme(theme)) {
          this.applyTheme(theme, true);
        }
      });
    });

    this.bindFullscreenToggle();
  }

  public getCurrentTheme(): ThemeId {
    return this.currentTheme;
  }

  public getFontScale(): number {
    return this.fontScalePercent;
  }

  public getSavedTheme(): ThemeId {
    try {
      const stored = localStorage.getItem('omniquiz_theme');
      if (stored && stored in LEGACY_THEME_MAP) {
        return LEGACY_THEME_MAP[stored]!;
      }
    } catch {
      // ignore storage errors
    }
    return 'dark';
  }

  public getSavedFontScale(): number {
    try {
      const stored = parseInt(localStorage.getItem('omniquiz_font_scale') || '100', 10);
      if (!isNaN(stored) && stored >= FONT_SCALE_MIN && stored <= FONT_SCALE_MAX) {
        return stored;
      }
    } catch {
      // ignore
    }
    return 100;
  }

  public isValidTheme(id: string): id is ThemeId {
    return id === 'dark' || id === 'light' || id === 'sepia';
  }

  public applyTheme(themeId: ThemeId, showNotification = true): void {
    const config = getThemeConfig(themeId);
    this.currentTheme = config.id;

    if (typeof document !== 'undefined') {
      THEMES_LIST.forEach((t) => document.body.classList.remove(`theme-${t.id}`));
      document.body.classList.add(`theme-${config.id}`);
      document.documentElement.setAttribute('data-theme', config.id);

      let metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
      if (!metaTheme) {
        metaTheme = document.createElement('meta');
        metaTheme.name = 'theme-color';
        document.head.appendChild(metaTheme);
      }
      metaTheme.content = config.metaThemeColor;

      const iconEl = document.getElementById('txt-quick-theme-icon');
      if (iconEl) iconEl.textContent = config.icon;

      const labelEl = document.getElementById('txt-quick-theme-label');
      if (labelEl) labelEl.textContent = config.name;

      const btnQuick = document.getElementById('btn-quick-theme');
      if (btnQuick) {
        btnQuick.title = `Giao diện: ${config.name} (${config.subtitle})`;
      }

      document.querySelectorAll<HTMLElement>('[data-theme-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-theme-choice') === config.id);
      });
    }

    try {
      localStorage.setItem('omniquiz_theme', config.id);
    } catch {
      // ignore
    }

    if (showNotification) {
      this.showToast(`${config.icon} Giao diện: ${config.name} — ${config.subtitle}`);
    }
  }

  public cycleTheme(): void {
    const idx = THEMES_LIST.findIndex((t) => t.id === this.currentTheme);
    const next = THEMES_LIST[(idx + 1) % THEMES_LIST.length] ?? DEFAULT_THEME_CONFIG;
    this.applyTheme(next.id, true);
  }

  public adjustFontScale(deltaSteps: number): number {
    const next = Math.min(
      FONT_SCALE_MAX,
      Math.max(FONT_SCALE_MIN, this.fontScalePercent + deltaSteps * FONT_SCALE_STEP)
    );
    this.applyFontScale(next, true);
    return next;
  }

  public applyFontScale(percent: number, showNotification = false): void {
    const clamped = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, percent));
    this.fontScalePercent = clamped;

    if (typeof document !== 'undefined') {
      document.documentElement.style.setProperty('--exam-font-scale', `${clamped / 100}`);
      document.querySelectorAll<HTMLElement>('.eos-font-scale-val').forEach((el) => {
        el.textContent = `${clamped}%`;
      });
    }

    try {
      localStorage.setItem('omniquiz_font_scale', String(clamped));
    } catch {
      // ignore
    }

    if (showNotification) {
      this.showToast(`Cỡ chữ đề thi: ${clamped}%`);
    }
  }

  public showToast(message: string): void {
    if (typeof document === 'undefined') return;
    let toast = document.getElementById('omni-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'omni-toast';
      toast.className = 'omni-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body?.appendChild(toast);
    }

    toast.textContent = message;
    toast.classList.add('show');

    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toast?.classList.remove('show');
    }, 2400);
  }

  private bindFullscreenToggle(): void {
    const btnFs = document.getElementById('btn-fullscreen-toggle');
    if (!btnFs) return;

    btnFs.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    document.addEventListener('fullscreenchange', () => {
      btnFs.textContent = document.fullscreenElement ? '🗗' : '⛶';
      btnFs.title = document.fullscreenElement ? 'Thoát toàn màn hình' : 'Toàn màn hình';
    });
  }
}

export const themeManager = new ThemeManager();
