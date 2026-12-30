/**
 * src/features/lobby/lobby-view.ts
 * Minimalist Academic FPT FE Lobby:
 * - Zone 1: File dropzone (.docx, .pdf, .txt, .csv, .tsv, .json) + Quick Paste (Quizlet / Text) + FPT FE Sample Buttons
 * - Zone 2: Local IndexedDB (Dexie) Exam Library with search, FPT course-code filter pills, editable course tag, best score badge, Play / Edit / Export JSON / Delete
 */

import type { Exam } from '../../shared/types';
import { localDB } from '../../shared/db/dexie-db';
import { analyticsService, FE_PASS_THRESHOLD } from '../analytics/analytics-service';
import { FPT_COURSE_CODES } from '../../shared/sample-banks';
import { escapeHtml } from '../../shared/security/sanitizer';
import { themeManager } from '../theme/theme-manager';

export interface LobbyHandlers {
  onFileSelected: (file: File) => Promise<void> | void;
  onPasteTextSubmitted: (rawText: string, title: string, courseCode?: string) => Promise<void> | void;
  onSampleSelected: (sampleKey: string) => Promise<void> | void;
  onOpenExam: (exam: Exam) => Promise<void> | void;
  onEditExam: (exam: Exam) => Promise<void> | void;
  onOpenStudioNew: () => Promise<void> | void;
}

export class LobbyView {
  private handlers: LobbyHandlers | null = null;
  private isInitialized = false;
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
   * Renders the local Dexie exam library with course filters and best FE scores
   */
  public async renderLibrary(): Promise<void> {
    const grid = document.getElementById('library-exams-grid');
    const pillsWrap = document.getElementById('library-course-pills');
    const countEl = document.getElementById('library-total-count');
    if (!grid) return;

    const [exams, statsMap] = await Promise.all([
      localDB.getAllExams(),
      analyticsService.getExamScoreStatsMap(),
    ]);

    // Filter out ephemeral retry exams from cluttering library unless saved
    const libraryExams = exams.filter((e) => e.sourceType !== 'retry');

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
              ? 'Kéo thả file DOCX/PDF/TXT/CSV vào khung phía trên hoặc mở đề mẫu PRF192 để bắt đầu.'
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
            <div class="lib-card-actions">
              <button type="button" class="btn-action btn-primary btn-sm" data-action="play" data-id="${escapeHtml(exam.id)}">
                ▶ Vào ôn/thi
              </button>
              <button type="button" class="btn-action btn-sm" data-action="edit" data-id="${escapeHtml(exam.id)}" title="Sửa câu hỏi & đáp án">
                ✏️ Sửa đề
              </button>
              <button type="button" class="btn-action btn-sm" data-action="export" data-id="${escapeHtml(exam.id)}" title="Xuất file JSON backup">
                ⬇ JSON
              </button>
              <button type="button" class="btn-action btn-sm btn-ghost-danger" data-action="delete" data-id="${escapeHtml(exam.id)}" title="Xóa bộ đề khỏi máy">
                🗑
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    // Bind card actions
    grid.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.getAttribute('data-action');
        const id = btn.getAttribute('data-id');
        if (!id) return;
        const target = filtered.find((e) => e.id === id);
        if (!target) return;

        if (action === 'play') {
          await this.handlers?.onOpenExam(target);
        } else if (action === 'edit') {
          await this.handlers?.onEditExam(target);
        } else if (action === 'export') {
          this.exportExamJson(target);
        } else if (action === 'delete') {
          const ok = window.confirm(`Xóa bộ đề "${target.title}" khỏi bộ nhớ máy?`);
          if (ok) {
            await localDB.deleteExam(target.id);
            themeManager.showToast(`Đã xóa "${target.title}"`);
            await this.renderLibrary();
          }
        } else if (action === 'edit-tag') {
          const next = window.prompt(
            `Nhập mã môn FPT (VD: ${FPT_COURSE_CODES.slice(0, 8).join(', ')}...):`,
            target.courseCode || target.subject || ''
          );
          if (next && next.trim()) {
            const cleanCode = next.trim();
            target.courseCode = cleanCode;
            target.subject = cleanCode;
            target.updatedAt = new Date().toISOString();
            await localDB.saveExam(target);
            themeManager.showToast(`Đã cập nhật mã môn: ${cleanCode}`);
            await this.renderLibrary();
          }
        }
      });
    });
  }

  private exportExamJson(exam: Exam): void {
    const blob = new Blob([JSON.stringify(exam, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(exam.courseCode || 'FE')}_${exam.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    themeManager.showToast('⬇ Đã xuất file JSON backup!');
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
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void this.handlers?.onFileSelected(file);
      }
    });
  }

  private bindFileInput(): void {
    const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
    if (!fileInput) return;

    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        void this.handlers?.onFileSelected(file);
      }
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
