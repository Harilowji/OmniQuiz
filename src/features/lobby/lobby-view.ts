/**
 * src/features/lobby/lobby-view.ts - Lobby & CBT Studio 2.0 Upload Hub
 * Governs the initial IDLE screen: Dropzone parsing, Curated Subject Banks,
 * Sample Modal Gallery, and 6-digit discrete OTP PIN Online Exam entry point.
 */

import { guildCardManager } from '../gamification/guild-card';
import { getSampleExamByKey } from '../../shared/sample-banks';
import { soundEngine } from '../../shared/audio/sound-engine';
import { themeManager } from '../theme/theme-manager';

export interface LobbyHandlers {
  onFileSelected: (file: File) => Promise<void> | void;
  onSampleSelected: (bankKey: string) => Promise<void> | void;
  onJoinRoom: (pin: string, studentName: string, sbd?: string) => Promise<void> | void;
}

export class LobbyView {
  private handlers: LobbyHandlers | null = null;
  private isInitialized = false;

  public init(handlers: LobbyHandlers): void {
    this.handlers = handlers;
    if (this.isInitialized) return;
    this.isInitialized = true;

    this.bindDropzone();
    this.bindFileInput();
    this.bindCuratedBanks();
    this.bindSampleGalleryModal();
    this.bindPinJoin();
    this.bindGuildCard();
    this.bindAzotaLobbyTabs();
    this.bindQuickQrAndRoster();
  }

  public show(): void {
    const uploadSection = document.getElementById('upload-section');
    if (uploadSection) {
      uploadSection.style.display = 'block';
    }
    this.bindGuildCard();
  }

  public hide(): void {
    const uploadSection = document.getElementById('upload-section');
    if (uploadSection) {
      uploadSection.style.display = 'none';
    }
  }

  private rateLimitInterval: ReturnType<typeof setInterval> | number = 0;

  /**
   * Temporarily lock OTP input controls during 429 Rate Limit
   */
  public lockForRateLimit(seconds = 60): void {
    clearInterval(this.rateLimitInterval);
    const otpInputs = document.querySelectorAll<HTMLInputElement>('.otp-digit');
    const legacyPinInput = document.getElementById('input-join-pin') as HTMLInputElement | null;
    const btnJoin = document.getElementById('btn-join-room') as HTMLButtonElement | null;

    otpInputs.forEach((inp) => {
      inp.disabled = true;
    });
    if (legacyPinInput) legacyPinInput.disabled = true;
    if (btnJoin) btnJoin.disabled = true;

    let remaining = seconds;
    const updateBtnText = () => {
      if (btnJoin) {
        btnJoin.textContent = `⏳ Chờ ${remaining}s...`;
      }
    };
    updateBtnText();

    this.rateLimitInterval = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(this.rateLimitInterval);
        otpInputs.forEach((inp) => {
          inp.disabled = false;
        });
        if (legacyPinInput) legacyPinInput.disabled = false;
        if (btnJoin) {
          btnJoin.disabled = false;
          btnJoin.textContent = 'Vào phòng thi ➔';
        }
      } else {
        updateBtnText();
      }
    }, 1000);
  }

  /**
   * Zone 1: Drag & Drop Area
   */
  private bindDropzone(): void {
    const dropzone = document.getElementById('dropzone-area');
    if (!dropzone) return;

    ['dragenter', 'dragover'].forEach((eventName) => {
      dropzone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      });
    });

    ['dragleave', 'drop'].forEach((eventName) => {
      dropzone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
      });
    });

    dropzone.addEventListener('drop', async (e) => {
      const dt = e.dataTransfer;
      if (dt && dt.files && dt.files.length > 0) {
        const file = dt.files[0];
        if (file) {
          if (file.type.startsWith('image/')) {
            soundEngine.playClick();
            const { visionExamImporter } = await import('../editor/vision-exam-importer');
            visionExamImporter.openVisionModal((questions) => {
              const app = (window as unknown as { OmniQuizAppInstance?: { loadQuestionsToStudio: (q: typeof questions) => void } }).OmniQuizAppInstance;
              app?.loadQuestionsToStudio(questions);
            });
          } else {
            this.handlers?.onFileSelected(file);
          }
        }
      }
    });
  }

  /**
   * Zone 1: File Input Button
   */
  private bindFileInput(): void {
    const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
    if (!fileInput) return;

    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        const file = fileInput.files[0];
        if (file) {
          this.handlers?.onFileSelected(file);
        }
        fileInput.value = ''; // Reset input to allow selecting same file again
      }
    });
  }

  /**
   * Zone 2: Curated Banks Dropdown & Quick Pills
   */
  private bindCuratedBanks(): void {
    const select = document.getElementById('sample-subject-select') as HTMLSelectElement | null;
    const btnLoad = document.getElementById('btn-load-sample');

    btnLoad?.addEventListener('click', () => {
      const selectedKey = select?.value;
      if (selectedKey) {
        this.handlers?.onSampleSelected(selectedKey);
      }
    });

    // Subject quick pills (.subj-pill)
    const pills = document.querySelectorAll<HTMLButtonElement>('.subj-pill');
    pills.forEach((pill) => {
      pill.addEventListener('click', () => {
        const key = pill.getAttribute('data-subj');
        if (key) {
          if (select) select.value = key;
          this.handlers?.onSampleSelected(key);
        }
      });
    });
  }

  /**
   * Zone 2: Sample Bank Gallery Modal Trigger & Card Clicks
   */
  private bindSampleGalleryModal(): void {
    const btnOpen = document.getElementById('btn-open-sample-gallery');
    const modal = document.getElementById('sample-gallery-modal');
    const btnClose = document.getElementById('btn-close-gallery-modal');

    const openGallery = () => {
      this.decorateGalleryPinBadges();
      if (modal) modal.style.display = 'flex';
      const searchInput = document.getElementById('gallery-search-input') as HTMLInputElement | null;
      if (searchInput) {
        searchInput.value = '';
        this.filterGalleryCards('');
        setTimeout(() => searchInput.focus(), 40);
      }
    };

    const closeGallery = () => {
      if (modal) modal.style.display = 'none';
    };

    btnOpen?.addEventListener('click', openGallery);
    btnClose?.addEventListener('click', closeGallery);

    // Clicking modal overlay backdrop closes it
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) {
        closeGallery();
      }
    });

    // Gallery item selection buttons & cards
    const galleryGrid = document.getElementById('gallery-cards-grid');
    if (galleryGrid) {
      this.decorateGalleryPinBadges();
      galleryGrid.querySelectorAll<HTMLElement>('.gallery-item-card').forEach((card) => {
        card.addEventListener('click', (e) => {
          const target = e.target as HTMLElement;
          if (target.closest('.gallery-badge-pin')) return;
          const selectBtn = target.closest<HTMLElement>('.btn-select-gallery-exam');
          const bankKey = selectBtn?.getAttribute('data-bank-key') || card.getAttribute('data-bank');
          if (bankKey) {
            closeGallery();
            this.handlers?.onSampleSelected(bankKey);
          }
        });
      });
    }

    this.bindGallerySearch();
  }

  private bindGallerySearch(): void {
    const searchInput = document.getElementById('gallery-search-input') as HTMLInputElement | null;
    const btnReset = document.getElementById('btn-reset-gallery-search');
    if (!searchInput) return;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    searchInput.addEventListener('input', () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        this.filterGalleryCards(searchInput.value);
      }, 120);
    });

    btnReset?.addEventListener('click', () => {
      searchInput.value = '';
      this.filterGalleryCards('');
      searchInput.focus();
    });
  }

  public filterGalleryCards(rawQuery: string): number {
    const galleryGrid = document.getElementById('gallery-cards-grid');
    if (!galleryGrid) return 0;

    const normalize = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();

    const query = normalize(rawQuery);
    const cards = Array.from(galleryGrid.querySelectorAll<HTMLElement>('.gallery-item-card'));
    let visibleCount = 0;

    cards.forEach((card) => {
      const text = normalize(card.textContent || '');
      const bank = normalize(card.getAttribute('data-bank') || '');
      const matched = !query || text.includes(query) || bank.includes(query);
      card.style.display = matched ? '' : 'none';
      if (matched) visibleCount++;
    });

    const countEl = document.getElementById('gallery-search-count');
    if (countEl) {
      countEl.textContent =
        visibleCount === cards.length
          ? `${cards.length} đề thi`
          : `${visibleCount}/${cards.length} đề thi`;
    }

    const emptyEl = document.getElementById('gallery-empty-state');
    if (emptyEl) {
      emptyEl.style.display = visibleCount === 0 ? 'flex' : 'none';
    }

    return visibleCount;
  }

  private decorateGalleryPinBadges(): void {
    const PIN_MAP: Record<string, string> = {
      informatics_10: '101201',
      chem_40_pdf: '102202',
      math_50: '103203',
      sat_math: '104204',
      physics_12: '105205',
      chem_12: '106206',
      english_thpt: '107207',
      social_12: '108208',
      quick_5: '109209',
    };

    const galleryGrid = document.getElementById('gallery-cards-grid');
    if (!galleryGrid) return;

    galleryGrid.querySelectorAll<HTMLElement>('.gallery-item-card').forEach((card) => {
      const bankKey = card.getAttribute('data-bank');
      if (bankKey && PIN_MAP[bankKey]) {
        const pin = PIN_MAP[bankKey];
        const badgesRow = card.querySelector('.gallery-badges');
        if (badgesRow && !card.querySelector('.gallery-badge-pin')) {
          const pinBadge = document.createElement('span');
          pinBadge.className = 'gallery-badge-pin';
          pinBadge.style.cssText =
            'background: rgba(0, 240, 255, 0.12); border: 1px dashed #00f0ff; color: #00f0ff; padding: 2px 8px; border-radius: 6px; font-family: monospace; font-size: 0.8rem; cursor: pointer; font-weight: 700; margin-left: 4px; display: inline-flex; align-items: center; gap: 4px;';
          pinBadge.title = `Bấm để sao chép mã PIN ${pin} và tự động điền vào ô phòng thi`;
          pinBadge.textContent = `🔑 PIN: ${pin} 📋`;

          pinBadge.addEventListener('click', (e) => {
            e.stopPropagation();
            void navigator.clipboard.writeText(pin);
            this.fillPinInputs(pin);
            const modal = document.getElementById('sample-gallery-modal');
            if (modal) modal.style.display = 'none';
          });

          badgesRow.appendChild(pinBadge);

          // Phase 6.0: Share Link & QR Button on Sample Exam Cards
          const shareBtn = document.createElement('span');
          shareBtn.className = 'gallery-badge-share';
          shareBtn.style.cssText =
            'background: rgba(99, 102, 241, 0.15); border: 1px solid #6366f1; color: #818cf8; padding: 2px 8px; border-radius: 6px; font-size: 0.8rem; cursor: pointer; font-weight: 600; margin-left: 6px; display: inline-flex; align-items: center; gap: 4px;';
          shareBtn.title = 'Chia sẻ đề thi này bằng Link hoặc mã QR';
          shareBtn.textContent = '🔗 Chia sẻ';

          shareBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const exam = await getSampleExamByKey(bankKey);
            if (exam) {
              soundEngine.playClick();
              const { shareExamLinkService } = await import('../classroom/share-exam-link');
              await shareExamLinkService.openShareModal(exam);
            }
          });

          badgesRow.appendChild(shareBtn);
        }
      }
    });
  }

  public showJoinError(message: string): void {
    const errEl = document.getElementById('lobby-join-error');
    if (errEl) {
      errEl.textContent = message;
      errEl.style.display = 'block';
      errEl.classList.remove('shake');
      void errEl.offsetWidth;
      errEl.classList.add('shake');
    }
    themeManager.showToast(message);
  }

  public clearJoinError(): void {
    const errEl = document.getElementById('lobby-join-error');
    if (errEl) {
      errEl.textContent = '';
      errEl.style.display = 'none';
    }
    document.querySelectorAll<HTMLElement>('.otp-digit, #input-join-name').forEach((el) => {
      el.removeAttribute('aria-invalid');
      el.classList.remove('input-invalid');
    });
  }

  public fillPinInputs(pin: string): void {
    this.clearJoinError();
    const otpInputs = Array.from(document.querySelectorAll<HTMLInputElement>('.otp-digit'));
    for (let i = 0; i < otpInputs.length; i++) {
      if (otpInputs[i]) otpInputs[i]!.value = pin.charAt(i) || '';
    }
    const legacy = document.getElementById('input-join-pin') as HTMLInputElement | null;
    if (legacy) legacy.value = pin;
    const nameInput = document.getElementById('input-join-name') as HTMLInputElement | null;
    nameInput?.focus();
  }

  /**
   * Zone 3: 6-Digit Discrete OTP PIN Online Room Form
   */
  private bindPinJoin(): void {
    const btnJoin = document.getElementById('btn-join-room');
    const inputLegacyPin = document.getElementById('input-join-pin') as HTMLInputElement | null;
    const inputName = document.getElementById('input-join-name') as HTMLInputElement | null;
    const inputSbd = document.getElementById('input-join-sbd') as HTMLInputElement | null;
    const otpInputs = Array.from(
      document.querySelectorAll<HTMLInputElement>('.otp-digit')
    );

    const getFullPin = (): string => {
      if (otpInputs.length === 6) {
        return otpInputs.map((inp) => inp.value.trim().toUpperCase()).join('');
      }
      return inputLegacyPin?.value.trim().toUpperCase() || '';
    };

    const syncPinValue = (pin: string) => {
      if (inputLegacyPin) {
        inputLegacyPin.value = pin;
      }
    };

    // OTP Discrete Inputs Management
    otpInputs.forEach((inp, idx) => {
      // 1. Auto-advance on input (strictly digits 0-9)
      inp.addEventListener('input', (e) => {
        this.clearJoinError();
        const target = e.target as HTMLInputElement;
        const digitsOnly = target.value.replace(/\D/g, '');
        target.value = digitsOnly.charAt(0);

        const full = getFullPin();
        syncPinValue(full);

        if (target.value && idx < otpInputs.length - 1) {
          otpInputs[idx + 1]?.focus();
          otpInputs[idx + 1]?.select();
        } else if (target.value && idx === otpInputs.length - 1) {
          // If 6th digit entered, advance to name input
          inputName?.focus();
        }
      });

      // 2. Backspace auto-retreat & Arrow key navigation
      inp.addEventListener('keydown', (e) => {
        // Block letters and special characters (allow navigation and control keys)
        if (
          !/[0-9]/.test(e.key) &&
          !['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter'].includes(e.key) &&
          !e.ctrlKey &&
          !e.metaKey
        ) {
          e.preventDefault();
          return;
        }

        if (e.key === 'Backspace') {
          if (!inp.value && idx > 0) {
            e.preventDefault();
            const prev = otpInputs[idx - 1];
            if (prev) {
              prev.value = '';
              prev.focus();
              syncPinValue(getFullPin());
            }
          }
        } else if (e.key === 'ArrowLeft' && idx > 0) {
          e.preventDefault();
          otpInputs[idx - 1]?.focus();
        } else if (e.key === 'ArrowRight' && idx < otpInputs.length - 1) {
          e.preventDefault();
          otpInputs[idx + 1]?.focus();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          inputName?.focus();
        }
      });

      // 3. Paste support across all 6 inputs (strips spaces, dashes, letters)
      inp.addEventListener('paste', (e) => {
        e.preventDefault();
        const clipboardData = e.clipboardData;
        if (!clipboardData) return;

        const pastedDigits = clipboardData
          .getData('text')
          .replace(/\D/g, '')
          .substring(0, 6);

        if (pastedDigits) {
          for (let i = 0; i < otpInputs.length; i++) {
            const digit = pastedDigits.charAt(i);
            const inputEl = otpInputs[i];
            if (inputEl) inputEl.value = digit;
          }

          syncPinValue(getFullPin());

          // Focus next unfilled input or the candidate name
          if (pastedDigits.length >= 6) {
            inputName?.focus();
          } else {
            otpInputs[pastedDigits.length]?.focus();
          }
        }
      });

      // Auto-select text on focus
      inp.addEventListener('focus', () => {
        inp.select();
      });
    });

    inputName?.addEventListener('input', () => {
      this.clearJoinError();
    });

    // Submit handler
    btnJoin?.addEventListener('click', () => {
      this.clearJoinError();
      const pin = getFullPin();
      const name = inputName?.value.trim() || '';
      const sbd = inputSbd?.value.trim() || undefined;

      if (!pin || pin.length < 4) {
        otpInputs.forEach((inp) => {
          inp.setAttribute('aria-invalid', 'true');
          inp.classList.add('input-invalid');
        });
        this.showJoinError('⚠️ Vui lòng nhập đầy đủ mã PIN phòng thi (4–6 chữ số, VD: 109209).');
        otpInputs[0]?.focus();
        return;
      }

      if (!name) {
        inputName?.setAttribute('aria-invalid', 'true');
        inputName?.classList.add('input-invalid');
        this.showJoinError('⚠️ Vui lòng nhập họ và tên thí sinh trước khi vào phòng.');
        inputName?.focus();
        return;
      }

      this.handlers?.onJoinRoom(pin, name, sbd);
    });

    // Enter in SBD triggers join
    inputSbd?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        btnJoin?.click();
      }
    });

    inputName?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        btnJoin?.click();
      }
    });
  }

  /**
   * Zone 4: Student Guild Card & Dojo/Arena Quick Select
   */
  private bindGuildCard(): void {
    const container = document.getElementById('guild-card-container');
    if (!container) return;

    guildCardManager.renderTo(container, (mode) => {
      if (mode === 'practice') {
        const sampleBtn =
          document.getElementById('btn-open-sample-gallery') ||
          document.getElementById('btn-open-gallery-modal');
        if (sampleBtn) sampleBtn.click();
      } else {
        // Open Boss Raid Arena Modal
        const app = (window as unknown as { OmniQuizAppInstance?: { openBossRaidFlow: () => void } }).OmniQuizAppInstance;
        if (app?.openBossRaidFlow) {
          app.openBossRaidFlow();
        } else {
          const firstDigit = document.getElementById('pin-digit-1');
          if (firstDigit) (firstDigit as HTMLInputElement).focus();
        }
      }
    });
  }

  /**
   * Phase 5 (Đợt 2.2): Switch cleanly between Azota Official Lobby and Self-Study Hub
   */
  private bindAzotaLobbyTabs(): void {
    const tabs = document.querySelectorAll<HTMLButtonElement>('.lobby-zone-tab');
    const cards = document.querySelectorAll<HTMLElement>('[data-lobby-zone]');
    if (!tabs.length || !cards.length) return;

    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.getAttribute('data-zone') || 'all';
        tabs.forEach((t) => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        cards.forEach((card) => {
          const zone = card.getAttribute('data-lobby-zone');
          card.style.display = target === 'all' || zone === target ? '' : 'none';
        });
      });
    });
  }

  /**
   * Phase 5 (Đợt 2.2): 1-2 tap QR/Share Link paste & roster selection
   */
  private bindQuickQrAndRoster(): void {
    const btnPasteShare = document.getElementById('btn-lobby-paste-share');
    btnPasteShare?.addEventListener('click', async () => {
      let raw = '';
      try {
        if (navigator.clipboard?.readText) {
          raw = (await navigator.clipboard.readText()).trim();
        }
      } catch {
        // Clipboard permission denied; fall back to prompt
      }
      if (!raw) {
        raw = (window.prompt('Dán mã PIN 6 số hoặc đường link chia sẻ (?pin=... / ?share=...):') || '').trim();
      }
      if (!raw) return;

      const pinMatch = raw.match(/(?:pin=|room=|^)(\d{6})(?:$|&|#)/i);
      if (pinMatch && pinMatch[1]) {
        this.fillPinInputs(pinMatch[1]);
        const nameInput = document.getElementById('input-join-name') as HTMLInputElement | null;
        nameInput?.focus();
        return;
      }

      const shareMatch = raw.match(/(?:share=|#share=)([^&\s]+)/);
      const payload = shareMatch?.[1] || raw;
      if (payload.length > 20) {
        const { shareExamLinkService } = await import('../classroom/share-exam-link');
        const decoded = await shareExamLinkService.decodeShareableExam(payload);
        if (decoded) {
          const app = (window as unknown as { OmniQuizAppInstance?: { openExamSetupModal: (e: typeof decoded) => void } }).OmniQuizAppInstance;
          app?.openExamSetupModal(decoded);
        } else {
          alert('Link hoặc mã chia sẻ không hợp lệ.');
        }
      }
    });
  }
}

export const lobbyView = new LobbyView();
