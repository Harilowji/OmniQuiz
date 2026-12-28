/**
 * @vitest-environment jsdom
 * tests/unit/auto-upgrade-2026.test.ts
 * Regression tests for unified sound sync, non-blocking inline lobby validation,
 * sample gallery live search & empty state, and keyboard shortcuts overlay.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LobbyView } from '../../src/features/lobby/lobby-view';
import { soundEngine } from '../../src/shared/audio/sound-engine';
import { KaTeXRenderer } from '../../src/shared/renderers/katex';
import { sanitizeHtml } from '../../src/shared/security/sanitizer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Auto-Upgrade 2026: Sound Sync, Lobby Validation & Gallery Search', () => {
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, String(v)); },
    removeItem: (k: string) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
  };

  beforeEach(() => {
    storageMap.clear();
    Object.defineProperty(window, 'localStorage', { value: mockLocalStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: mockLocalStorage, configurable: true, writable: true });
    document.body.innerHTML = '';
  });

  it('keeps navbar toggle and Tools Modal sound pills synced via SoundEngine', () => {
    document.body.innerHTML = `
      <button id="btn-sound-toggle">🔊</button>
      <button class="btn-sound-choice" id="btn-sound-on" data-sound="true">Bật</button>
      <button class="btn-sound-choice" id="btn-sound-off" data-sound="false">Tắt</button>
    `;

    soundEngine.setSoundEnabled(false);
    expect(localStorage.getItem('omniquiz_sound_enabled')).toBe('false');
    expect(document.getElementById('btn-sound-toggle')?.textContent).toBe('🔇');
    expect(document.getElementById('btn-sound-off')?.classList.contains('active')).toBe(true);
    expect(document.getElementById('btn-sound-on')?.classList.contains('active')).toBe(false);

    soundEngine.setSoundEnabled(true);
    expect(localStorage.getItem('omniquiz_sound_enabled')).toBe('true');
    expect(document.getElementById('btn-sound-toggle')?.textContent).toBe('🔊');
    expect(document.getElementById('btn-sound-on')?.classList.contains('active')).toBe(true);
    expect(document.getElementById('btn-sound-off')?.classList.contains('active')).toBe(false);
  });

  it('shows accessible inline validation error instead of blocking alert on empty PIN or name', () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    document.body.innerHTML = `
      <div id="upload-section">
        <div class="otp-inputs-row">
          <input type="text" class="otp-digit" maxlength="1" />
          <input type="text" class="otp-digit" maxlength="1" />
          <input type="text" class="otp-digit" maxlength="1" />
          <input type="text" class="otp-digit" maxlength="1" />
          <input type="text" class="otp-digit" maxlength="1" />
          <input type="text" class="otp-digit" maxlength="1" />
        </div>
        <input type="hidden" id="input-join-pin" />
        <input type="text" id="input-join-name" value="" />
        <input type="text" id="input-join-sbd" value="" />
        <button id="btn-join-room">Vào phòng thi</button>
        <div id="lobby-join-error" role="alert" style="display: none;"></div>
      </div>
    `;

    const onJoinRoom = vi.fn();
    const lobby = new LobbyView();
    lobby.init({ onFileSelected: vi.fn(), onSampleSelected: vi.fn(), onJoinRoom });

    const btnJoin = document.getElementById('btn-join-room')!;
    const errEl = document.getElementById('lobby-join-error')!;

    // 1. Empty PIN -> inline error, no window.alert
    btnJoin.click();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(onJoinRoom).not.toHaveBeenCalled();
    expect(errEl.style.display).toBe('block');
    expect(errEl.textContent).toContain('PIN');

    // 2. Fill PIN but empty name -> inline name error
    lobby.fillPinInputs('109209');
    expect(errEl.style.display).toBe('none');
    btnJoin.click();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(errEl.style.display).toBe('block');
    expect(errEl.textContent).toContain('tên');

    // 3. Typing name clears inline error and lets submit pass
    const nameInput = document.getElementById('input-join-name') as HTMLInputElement;
    nameInput.value = 'Nguyễn Văn A';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(errEl.style.display).toBe('none');

    btnJoin.click();
    expect(onJoinRoom).toHaveBeenCalledWith('109209', 'Nguyễn Văn A', undefined);
    alertSpy.mockRestore();
  });

  it('filters sample gallery cards with diacritic-insensitive search and shows empty state', () => {
    document.body.innerHTML = `
      <div id="sample-gallery-modal" style="display: flex;">
        <input id="gallery-search-input" type="search" />
        <span id="gallery-search-count">3 đề thi</span>
        <div id="gallery-cards-grid">
          <div class="gallery-item-card" data-bank="math_50">
            <h4>Toán học - Đề thi thử THPT</h4>
            <div class="gallery-badges"></div>
          </div>
          <div class="gallery-item-card" data-bank="sat_math">
            <h4>Digital SAT Math</h4>
            <div class="gallery-badges"></div>
          </div>
          <div class="gallery-item-card" data-bank="quick_5">
            <h4>Đề kiểm tra nhanh (5 câu)</h4>
            <div class="gallery-badges"></div>
          </div>
        </div>
        <div id="gallery-empty-state" style="display: none;">
          <button id="btn-reset-gallery-search">Reset</button>
        </div>
      </div>
    `;

    const lobby = new LobbyView();
    lobby.init({ onFileSelected: vi.fn(), onSampleSelected: vi.fn(), onJoinRoom: vi.fn() });

    expect(lobby.filterGalleryCards('toan')).toBe(1);
    expect(document.getElementById('gallery-search-count')?.textContent).toBe('1/3 đề thi');
    expect(document.getElementById('gallery-empty-state')?.style.display).toBe('none');

    // Search by PIN badge decorated on quick_5 (109209)
    expect(lobby.filterGalleryCards('109209')).toBe(1);

    // Non-matching query displays empty state
    expect(lobby.filterGalleryCards('khong-ton-tai-xyz')).toBe(0);
    expect(document.getElementById('gallery-empty-state')?.style.display).toBe('flex');

    // Reset button restores full list
    document.getElementById('btn-reset-gallery-search')?.click();
    expect(document.getElementById('gallery-search-count')?.textContent).toBe('3 đề thi');
    expect(document.getElementById('gallery-empty-state')?.style.display).toBe('none');
  });

  it('removes duplicate manual manifest link and legacy CDN KaTeX 0.16 link from index.html', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf-8');
    expect(html).not.toContain('href="manifest.json"');
    expect(html).not.toContain('katex@0.16.11');
    expect(html).toContain('id="shortcuts-modal"');
    expect(html).toContain('id="gallery-search-input"');
    expect(html).toContain('id="lobby-join-error"');
  });

  it('preserves KaTeX SVG preserveAspectRatio for \\sqrt radicals while stripping XSS payloads', () => {
    const rendered = KaTeXRenderer.renderTextWithMath('$\\sqrt{41}$<img src=x onerror=alert(1)>');
    const clean = sanitizeHtml(rendered);
    expect(clean).toContain('preserveAspectRatio="xMinYMin slice"');
    expect(clean).toContain('<path');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('alert(1)');
  });
});
