/**
 * src/features/lobby/lobby-view.ts
 * Minimalist Academic FPT FE Lobby:
 * - Zone 1: Multi-file dropzone (.docx, .pdf, .txt, .csv, .tsv, .json) + Quick Paste (Quizlet / Text) + FPT FE Sample Buttons
 * - Zone 2: Local IndexedDB (Dexie) Exam Library with search, FPT course-code filter pills,
 *           Mastery % progress bar ("Đã thuộc X/N câu"), 1-click "Ôn N câu sai",
 *           Play / Edit / Export (.TXT, Quizlet TSV, JSON) / Delete, and Full Library Backup & Restore.
 */

import type { Exam } from '../../shared/types';
import { localDB } from '../../shared/db/dexie-db';
import {
  analyticsService,
  exportExamToQuizletTsv,
  exportExamToTxt,
  FE_PASS_THRESHOLD,
} from '../analytics/analytics-service';
import { FPT_COURSE_CODES } from '../../shared/sample-banks';
import { escapeHtml } from '../../shared/security/sanitizer';
import { themeManager } from '../theme/theme-manager';

export interface LobbyHandlers {
  onFilesSelected?: (files: File[]) => Promise<void> | void;
  onFileSelected?: (file: File) => Promise<void> | void;
  onPasteTextSubmitted: (rawText: string, title: string, courseCode?: string) => Promise<void> | void;
  onSampleSelected: (sampleKey: string) => Promise<void> | void;
  onOpenExam: (exam: Exam) => Promise<void> | void;
  onReviewWrongQuestions?: (exam: Exam, wrongQuestionIds: string[]) => Promise<void> | void;
  onEditExam: (exam: Exam) => Promise<void> | void;
  onOpenStudioNew: () => Promise<void> | void;
}

export class LobbyView {
  private handlers: LobbyHandlers | null = null;
  private isInitialized = false;
  private dropdownListenersBound = false;
  private searchQuery = '';
  private activeCourseFilter = 'ALL';

  public init(handlers: LobbyHandlers): void {
    this.handlers = handlers;
    if (this.isInitialized) return;
    this.isInitialized = true;

    this.bindDropzone();
    this.bindFileInput();
    this.bindQuickActions();
    this.bindPasteModal();
    this.bindLibraryFilters();
    this.bindExportDropdownAutoClose();
  }

  private bindExportDropdownAutoClose(): void {
    if (this.dropdownListenersBound) return;
    this.dropdownListenersBound = true;

    document.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const insideDropdown = target?.closest('.export-dropdown');
      document.querySelectorAll<HTMLDetailsElement>('.export-dropdown[open]').forEach((el) => {
        if (el !== insideDropdown) {
          el.removeAttribute('open');
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll<HTMLDetailsElement>('.export-dropdown[open]').forEach((el) => {
          el.removeAttribute('open');
        });
      }
    });
  }

  public show(): void {
    const uploadSection = document.getElementById('upload-section');
    if (uploadSection) uploadSection.style.display = 'block';
    void this.renderLibrary();
  }

  public hide(): void {
    const uploadSection = document.getElementById('upload-section');
    if (uploadSection) uploadSection.style.display = 'none';
  }

  /**
   * Renders the local Dexie exam library with course filters, Mastery %, Wrong-Question Review, and Exports
   */
  public async renderLibrary(): Promise<void> {
    const grid = document.getElementById('library-exams-grid');
    const pillsWrap = document.getElementById('library-course-pills');
    const countEl = document.getElementById('library-total-count');
    if (!grid) return;

    let exams: Exam[] = [];
    let statsMap = new Map<string, Awaited<ReturnType<typeof analyticsService.getExamScoreStatsMap>> extends Map<string, infer V> ? V : never>();
    let masteryMap = new Map<string, Awaited<ReturnType<typeof analyticsService.getExamMasteryStatsMap>> extends Map<string, infer V> ? V : never>();
    let libraryExams: Exam[] = [];

    try {
      exams = await localDB.getAllExams();
      // Filter out ephemeral retry exams from cluttering library unless saved
      libraryExams = exams.filter((e) => e.sourceType !== 'retry');

      [statsMap, masteryMap] = await Promise.all([
        analyticsService.getExamScoreStatsMap(),
        analyticsService.getExamMasteryStatsMap(libraryExams),
      ]);
    } catch (err) {
      console.warn('[Lobby Render Library Warning]', err);
      grid.innerHTML = `
        <div class="library-empty-state">
          <div class="library-empty-icon">⚠️</div>
          <h4>Không thể đọc thư viện đề từ IndexedDB</h4>
          <p>Hãy thử tải lại trang hoặc kiểm tra quyền lưu trữ của trình duyệt.</p>
        </div>
      `;
      return;
    }

    // Dynamic course pills
    if (pillsWrap) {
      const codes = Array.from(
        new Set(libraryExams.map((e) => (e.courseCode || e.subject || 'FE').toUpperCase()))
      ).sort();

      if (this.activeCourseFilter !== 'ALL' && !codes.includes(this.activeCourseFilter)) {
        this.activeCourseFilter = 'ALL';
      }

      const pillsHtml = [
        `<button type="button" class="course-pill ${this.activeCourseFilter === 'ALL' ? 'active' : ''}" data-course="ALL">Tất cả (${libraryExams.length})</button>`,
        ...codes.map((code) => {
          const n = libraryExams.filter(
            (e) => (e.courseCode || e.subject || 'FE').toUpperCase() === code
          ).length;
          return `<button type="button" class="course-pill ${this.activeCourseFilter === code ? 'active' : ''}" data-course="${escapeHtml(code)}">${escapeHtml(code)} (${n})</button>`;
        }),
      ].join('');

      pillsWrap.innerHTML = pillsHtml;
      pillsWrap.querySelectorAll<HTMLButtonElement>('.course-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.activeCourseFilter = btn.getAttribute('data-course') || 'ALL';
          void this.renderLibrary();
        });
      });
    }

    const q = this.searchQuery
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

    const filtered = libraryExams.filter((exam) => {
      const code = (exam.courseCode || exam.subject || 'FE').toUpperCase();
      if (this.activeCourseFilter !== 'ALL' && code !== this.activeCourseFilter) return false;
      if (!q) return true;
      const haystack = `${exam.title} ${code} ${exam.description || ''}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      return haystack.includes(q);
    });

    if (countEl) {
      countEl.textContent = `${filtered.length} bộ đề`;
    }

    if (filtered.length === 0) {
      grid.innerHTML = `
        <div class="library-empty-state">
          <div class="library-empty-icon">📚</div>
          <h4>${libraryExams.length === 0 ? 'Chưa có bộ đề nào trong máy' : 'Không tìm thấy bộ đề phù hợp'}</h4>
          <p>${
            libraryExams.length === 0
              ? 'Kéo thả 1 hoặc nhiều file DOCX/PDF/TXT/CSV vào khung phía trên hoặc mở đề mẫu PRF192 để bắt đầu.'
              : 'Thử đổi từ khóa tìm kiếm hoặc chọn bộ lọc "Tất cả".'
          }</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = filtered
      .map((exam) => {
        const code = exam.courseCode || exam.subject || 'FE';
        const stats = statsMap.get(exam.id);
        const mastery = masteryMap.get(exam.id) || {
          examId: exam.id,
          totalQuestions: exam.questions.length,
          masteredCount: 0,
          masteryPercent: 0,
          wrongQuestionIds: [],
          wrongCount: 0,
        };

        const scoreBadge = stats
          ? `<span class="lib-score-badge ${stats.bestScore10 >= FE_PASS_THRESHOLD ? 'score-pass' : 'score-fail'}" title="Điểm cao nhất (${stats.attemptCount} lượt)">
              Cao nhất: ${stats.bestScore10.toFixed(2)}/10
            </span>`
          : `<span class="lib-score-badge score-none">Chưa thi</span>`;

        const missingCount = exam.questions.filter(
          (item) => !item.correctAnswer || item.correctAnswer.length === 0
        ).length;
        const warnTag =
          missingCount > 0
            ? `<span class="lib-warn-badge" title="${missingCount} câu thiếu đáp án">⚠ ${missingCount} thiếu ĐA</span>`
            : '';

        const wrongBtnHtml =
          mastery.wrongCount > 0
            ? `<button type="button" class="btn-action btn-sm btn-review-wrong" data-action="review-wrong" data-id="${escapeHtml(exam.id)}" title="Luyện ngay các câu sai (đúng 2 lần liên tiếp để tự động gỡ)">
                🎯 Ôn ${mastery.wrongCount} câu sai
              </button>`
            : '';

        return `
          <article class="library-exam-card" data-exam-id="${escapeHtml(exam.id)}">
            <div class="lib-card-top">
              <button type="button" class="lib-course-tag" data-action="edit-tag" data-id="${escapeHtml(exam.id)}" title="Bấm để đổi mã môn FPT">
                ${escapeHtml(code)}
              </button>
              <div class="lib-meta-badges">
                <span class="lib-count-badge">${exam.questions.length} câu</span>
                ${scoreBadge}
                ${warnTag}
              </div>
            </div>
            <h4 class="lib-card-title" title="${escapeHtml(exam.title)}">${escapeHtml(exam.title)}</h4>
            <div class="lib-mastery-block" aria-label="Tiến độ thuộc bài">
              <div class="lib-mastery-header">
                <span class="lib-mastery-label">Đã thuộc <strong>${mastery.masteredCount}/${mastery.totalQuestions}</strong> câu (${mastery.masteryPercent}%)</span>
                ${
                  mastery.wrongCount > 0
                    ? `<span class="lib-mastery-wrong-pill">${mastery.wrongCount} cần ôn</span>`
                    : mastery.masteryPercent === 100
                      ? `<span class="lib-mastery-done-pill">✓ Hoàn hảo</span>`
                      : ''
                }
              </div>
              <div class="lib-mastery-track">
                <div class="lib-mastery-fill" style="width: ${mastery.masteryPercent}%;"></div>
              </div>
            </div>
            <div class="lib-card-actions">
              <button type="button" class="btn-action btn-primary btn-sm" data-action="play" data-id="${escapeHtml(exam.id)}">
                ▶ Vào ôn/thi
              </button>
              ${wrongBtnHtml}
              <button type="button" class="btn-action btn-sm" data-action="edit" data-id="${escapeHtml(exam.id)}" title="Sửa câu hỏi & đáp án">
                ✏️ Sửa
              </button>
              <details class="export-dropdown">
                <summary class="btn-action btn-sm export-dropdown-trigger" aria-label="Xuất bộ đề">Xuất ▾</summary>
                <div class="export-dropdown-menu" role="menu">
                  <button type="button" class="export-dropdown-item" role="menuitem" data-action="export-txt" data-id="${escapeHtml(exam.id)}">📄 Xuất .TXT</button>
                  <button type="button" class="export-dropdown-item" role="menuitem" data-action="export-tsv" data-id="${escapeHtml(exam.id)}">🗂️ Quizlet .TSV</button>
                  <button type="button" class="export-dropdown-item" role="menuitem" data-action="export" data-id="${escapeHtml(exam.id)}">💾 Backup .JSON</button>
                </div>
              </details>
              <button type="button" class="btn-action btn-sm btn-ghost-danger" data-action="delete" data-id="${escapeHtml(exam.id)}" title="Xóa bộ đề khỏi máy" aria-label="Xóa bộ đề">
                🗑
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    // Bind card actions
    grid.querySelectorAll<HTMLDetailsElement>('.export-dropdown').forEach((detailsEl) => {
      detailsEl.addEventListener('toggle', () => {
        if (!detailsEl.open) return;
        grid.querySelectorAll<HTMLDetailsElement>('.export-dropdown[open]').forEach((other) => {
          if (other !== detailsEl) other.removeAttribute('open');
        });
      });
    });

    grid.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.closest<HTMLDetailsElement>('.export-dropdown')?.removeAttribute('open');
        const action = btn.getAttribute('data-action');
        const id = btn.getAttribute('data-id');
        if (!id) return;
        const target = filtered.find((e) => e.id === id);
        if (!target) return;

        if (action === 'play') {
          await this.handlers?.onOpenExam(target);
        } else if (action === 'review-wrong') {
          const mastery = masteryMap.get(target.id);
          if (mastery && mastery.wrongQuestionIds.length > 0) {
            await this.handlers?.onReviewWrongQuestions?.(target, mastery.wrongQuestionIds);
          }
        } else if (action === 'edit') {
          await this.handlers?.onEditExam(target);
        } else if (action === 'export') {
          this.exportExamFile(
            JSON.stringify(target, null, 2),
            `${this.safeFileBase(target)}.json`,
            'application/json',
            '⬇ Đã xuất file JSON backup!'
          );
        } else if (action === 'export-txt') {
          this.exportExamFile(
            exportExamToTxt(target),
            `${this.safeFileBase(target)}.txt`,
            'text/plain;charset=utf-8',
            '⬇ Đã xuất file .TXT để chia sẻ!'
          );
        } else if (action === 'export-tsv') {
          this.exportExamFile(
            exportExamToQuizletTsv(target),
            `${this.safeFileBase(target)}_quizlet.tsv`,
            'text/tab-separated-values;charset=utf-8',
            '⬇ Đã xuất file Quizlet TSV!'
          );
        } else if (action === 'delete') {
          const ok = window.confirm(`Xóa bộ đề "${target.title}" khỏi bộ nhớ máy?`);
          if (ok) {
            try {
              const activeBefore = await localDB.loadActiveSession();
              await localDB.deleteExam(target.id);
              if (
                activeBefore &&
                (activeBefore.exam?.id === target.id || activeBefore.exam?.sourceExamId === target.id)
              ) {
                const banner = document.getElementById('recovery-banner');
                if (banner) banner.style.display = 'none';
              }
              themeManager.showToast(`Đã xóa "${target.title}"`);
              await this.renderLibrary();
            } catch (err) {
              console.warn('[Lobby Delete Exam Warning]', err);
              themeManager.showToast('Không thể xóa bộ đề lúc này.');
            }
          }
        } else if (action === 'edit-tag') {
          const next = window.prompt(
            `Nhập mã môn FPT (VD: ${FPT_COURSE_CODES.slice(0, 8).join(', ')}...):`,
            target.courseCode || target.subject || ''
          );
          if (next && next.trim()) {
            try {
              const cleanCode = next.trim();
              target.courseCode = cleanCode;
              target.subject = cleanCode;
              target.updatedAt = new Date().toISOString();
              await localDB.saveExam(target);
              themeManager.showToast(`Đã cập nhật mã môn: ${cleanCode}`);
              await this.renderLibrary();
            } catch (err) {
              console.warn('[Lobby Edit Tag Warning]', err);
              themeManager.showToast('Không thể cập nhật mã môn lúc này.');
            }
          }
        }
      });
    });
  }

  private safeFileBase(exam: Exam): string {
    return `${exam.courseCode || 'FE'}_${exam.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 42)}`;
  }

  private exportExamFile(content: string, filename: string, mimeType: string, toastMsg: string): void {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      URL.revokeObjectURL(url);
    }
    themeManager.showToast(toastMsg);
  }

  private emitFiles(fileList: FileList | null | undefined): void {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    if (this.handlers?.onFilesSelected) {
      void this.handlers.onFilesSelected(files);
    } else if (files[0] && this.handlers?.onFileSelected) {
      void this.handlers.onFileSelected(files[0]);
    }
  }

  private bindDropzone(): void {
    const dropzone = document.getElementById('dropzone-area');
    if (!dropzone) return;

    ['dragenter', 'dragover'].forEach((ev) => {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      });
    });

    ['dragleave', 'drop'].forEach((ev) => {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
      });
    });

    dropzone.addEventListener('drop', (e) => {
      this.emitFiles(e.dataTransfer?.files);
    });
  }

  private bindFileInput(): void {
    const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
    if (!fileInput) return;

    fileInput.addEventListener('change', () => {
      this.emitFiles(fileInput.files);
      fileInput.value = '';
    });
  }

  private bindQuickActions(): void {
    document.getElementById('btn-open-sample-prf')?.addEventListener('click', () => {
      void this.handlers?.onSampleSelected('fe_sample_prf192');
    });

    document.getElementById('btn-open-sample-dbi')?.addEventListener('click', () => {
      void this.handlers?.onSampleSelected('fe_sample_dbi202');
    });

    document.getElementById('btn-open-studio-hero')?.addEventListener('click', () => {
      void this.handlers?.onOpenStudioNew();
    });
  }

  private bindPasteModal(): void {
    const btnOpen = document.getElementById('btn-open-paste-modal');
    const modal = document.getElementById('paste-quiz-modal');
    const btnClose = document.getElementById('btn-close-paste-modal');
    const btnCancel = document.getElementById('btn-cancel-paste-modal');
    const btnParse = document.getElementById('btn-submit-paste-quiz');
    const textarea = document.getElementById('paste-quiz-textarea') as HTMLTextAreaElement | null;
    const titleInput = document.getElementById('paste-quiz-title') as HTMLInputElement | null;
    const courseInput = document.getElementById('paste-quiz-course') as HTMLInputElement | null;

    const close = () => {
      if (modal) modal.style.display = 'none';
    };

    btnOpen?.addEventListener('click', () => {
      if (modal) {
        modal.style.display = 'flex';
        setTimeout(() => textarea?.focus(), 40);
      }
    });

    btnClose?.addEventListener('click', close);
    btnCancel?.addEventListener('click', close);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });

    btnParse?.addEventListener('click', async () => {
      const raw = textarea?.value.trim() || '';
      if (!raw) {
        themeManager.showToast('Vui lòng dán nội dung câu hỏi hoặc Quizlet trước khi phân tích.');
        return;
      }
      const title = titleInput?.value.trim() || 'Đề ôn tập FE (Dán nhanh)';
      const course = courseInput?.value.trim() || undefined;
      close();
      await this.handlers?.onPasteTextSubmitted(raw, title, course);
      if (textarea) textarea.value = '';
    });
  }

  private bindLibraryFilters(): void {
    const searchInput = document.getElementById('library-search-input') as HTMLInputElement | null;
    if (!searchInput) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    searchInput.addEventListener('input', () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        this.searchQuery = searchInput.value;
        void this.renderLibrary();
      }, 120);
    });
  }
}

export const lobbyView = new LobbyView();
