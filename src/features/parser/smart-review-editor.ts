/**
 * src/features/parser/smart-review-editor.ts
 * Smart Review & Split-Screen Verification Editor for OmniQuiz FE:
 * - Left pane: original extracted text with quick anchors & filter bar
 * - Right pane: editable A–F question cards with 1-click single/multi-select toggle
 * - Quick filters: Tất cả | Thiếu đáp án (N) | Chọn nhiều (N) | Có code/công thức (N)
 * - Quick Key Import supporting A–F & multi-select (e.g. "1A 2BD 3C 4AEF")
 * - Editable exam title & FPT course code tag
 */

import type { Exam, Question, ParserWarning } from '../../shared/types';
import type { ParseExamReportResult } from './document-parser';
import { deduplicateQuestions, findDuplicateQuestionGroups } from './document-parser';
import { parseQuickAnswerKey } from '../editor/question-studio';
import { detectFptCourseCode, FPT_COURSE_CODES } from '../../shared/sample-banks';
import { KaTeXRenderer } from '../../shared/renderers/katex';
import { CodeRenderer } from '../../shared/renderers/code';
import { escapeHtml, sanitizeHtml, sanitizeSafeUrl } from '../../shared/security/sanitizer';
import { themeManager } from '../theme/theme-manager';

type FilterType = 'all' | 'missing_answer' | 'duplicates' | 'multi_select' | 'code_or_math';

export class SmartReviewEditor {
  private modalEl: HTMLElement | null = null;
  private currentExam: Exam | null = null;
  private warnings: ParserWarning[] = [];
  private rawText: string = '';
  private activeFilter: FilterType = 'all';
  private onConfirmCallback: ((exam: Exam) => void) | null = null;
  private activeCardIndex: number | null = null;

  public init(): void {
    this.modalEl = document.getElementById('smart-review-modal');
  }

  public open(report: ParseExamReportResult, onConfirm: (updatedExam: Exam) => void): void {
    if (!this.modalEl || !this.modalEl.isConnected) this.init();

    this.currentExam = structuredClone(report.exam);
    this.warnings = [...report.warnings];
    this.rawText = report.rawExtractedText || '';
    this.activeFilter = 'all';
    this.onConfirmCallback = onConfirm;
    this.activeCardIndex = null;

    if (this.modalEl) {
      this.modalEl.style.display = 'flex';
      this.modalEl.style.zIndex = '9990';
      document.body.classList.add('modal-open');
      this.render();
    }
  }

  public close(): void {
    if (this.modalEl) {
      this.modalEl.style.display = 'none';
      document.body.classList.remove('modal-open');
    }
  }

  private hasCodeOrMath(q: Question): boolean {
    if (q.codeSnippet?.code) return true;
    const text = `${q.text} ${q.options.join(' ')}`;
    return /```|\$[^$]+\$|\\frac|\\sqrt/.test(text);
  }

  private isMultiSelect(q: Question): boolean {
    return q.type === 'multiple' || (q.expectedAnswerCount ?? 1) > 1 || q.correctAnswer.length > 1;
  }

  private updateValidationWarnings(): void {
    if (!this.currentExam) return;
    this.warnings = [];

    this.currentExam.questions.forEach((q, idx) => {
      q.index = idx + 1;
      if (q.type !== 'short_answer') {
        if (!q.options || q.options.length < 2) {
          this.warnings.push({
            questionIndex: q.index,
            type: 'missing_options',
            message: `Câu ${q.index} chỉ có ${q.options?.length ?? 0} lựa chọn.`,
          });
        }
        if (!q.correctAnswer || q.correctAnswer.length === 0) {
          this.warnings.push({
            questionIndex: q.index,
            type: 'missing_answer',
            message: `Câu ${q.index} chưa có đáp án đúng.`,
          });
        }
      } else if (!q.shortAnswerKey?.trim()) {
        this.warnings.push({
          questionIndex: q.index,
          type: 'missing_answer',
          message: `Câu ${q.index} chưa có đáp số.`,
        });
      }
    });
  }

  private render(): void {
    if (!this.modalEl || !this.currentExam) return;

    this.updateValidationWarnings();

    const allQuestions = this.currentExam.questions;
    const missingAnsQuestions = allQuestions.filter((q) =>
      q.type === 'short_answer' ? !q.shortAnswerKey?.trim() : !q.correctAnswer || q.correctAnswer.length === 0
    );
    const dupAnalysis = findDuplicateQuestionGroups(allQuestions);
    const duplicateCount = dupAnalysis.duplicateCount;
    const duplicateClusterQuestions = allQuestions.filter(
      (_q, idx) => dupAnalysis.duplicateIndices.has(idx) || dupAnalysis.keptDuplicateOriginals.has(idx)
    );
    const multiSelectQuestions = allQuestions.filter((q) => this.isMultiSelect(q));
    const codeMathQuestions = allQuestions.filter((q) => this.hasCodeOrMath(q));

    let visibleQuestions = allQuestions;
    if (this.activeFilter === 'missing_answer') visibleQuestions = missingAnsQuestions;
    else if (this.activeFilter === 'duplicates') visibleQuestions = duplicateClusterQuestions;
    else if (this.activeFilter === 'multi_select') visibleQuestions = multiSelectQuestions;
    else if (this.activeFilter === 'code_or_math') visibleQuestions = codeMathQuestions;

    const total = allQuestions.length;
    const missingCount = missingAnsQuestions.length;
    const courseOptions = FPT_COURSE_CODES.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');

    const html = `
      <div class="modal-content smart-review-card">
        <div class="smart-review-header">
          <div class="smart-review-title-group">
            <div class="smart-review-badge">Rà soát & Chuẩn hóa Đề FE</div>
            <div class="smart-review-meta-inputs">
              <input type="text" id="sr-exam-title-input" class="sr-title-input" value="${escapeHtml(this.currentExam.title)}" aria-label="Tên bộ đề" placeholder="Tên bộ đề..." />
              <input type="text" id="sr-course-code-input" class="sr-course-input" list="sr-fpt-codes" value="${escapeHtml(this.currentExam.courseCode || this.currentExam.subject || '')}" aria-label="Mã môn FPT" placeholder="Mã môn (PRF192...)" />
              <datalist id="sr-fpt-codes">${courseOptions}</datalist>
            </div>
          </div>
          <button type="button" class="btn-modal-close-icon" id="btn-close-smart-review" title="Đóng" aria-label="Đóng cửa sổ rà soát">✕</button>
        </div>

        ${
          missingCount > 0
            ? `
          <div class="smart-review-alert-banner">
            <div class="alert-banner-text">
              <span class="alert-icon">⚠️</span>
              <span>Có <strong>${missingCount}/${total} câu</strong> chưa có đáp án đúng. Không tự gán mặc định A — hãy chọn trực tiếp hoặc dùng Nhập nhanh chuỗi đáp án!</span>
            </div>
            <div class="alert-banner-actions">
              <button type="button" class="btn-action btn-sm btn-quick-key-import" id="btn-quick-key-import">
                ⚡ Nhập nhanh chuỗi đáp án (A–F)
              </button>
              <button type="button" class="btn-action btn-sm btn-jump-error" id="btn-jump-next-error">
                🔍 Tới câu thiếu đáp án
              </button>
            </div>
          </div>
        `
            : `
          <div class="smart-review-success-banner">
            <span class="success-icon">✅</span>
            <span>Tất cả <strong>${total} câu hỏi</strong> đã đầy đủ đáp án và sẵn sàng vào phòng thi FE.</span>
            <button type="button" class="btn-action btn-sm btn-quick-key-import" id="btn-quick-key-import" style="margin-left: auto;">
              ⚡ Nhập lại chuỗi đáp án (A–F)
            </button>
          </div>
        `
        }

        ${
          duplicateCount > 0
            ? `
          <div class="smart-review-dup-banner">
            <div class="alert-banner-text">
              <span class="alert-icon">🔁</span>
              <span>Phát hiện <strong>${duplicateCount} câu trùng lặp</strong> (đã tự động ưu tiên giữ lại bản có đáp án/giải thích đầy đủ hơn).</span>
            </div>
            <div class="alert-banner-actions">
              <button type="button" class="btn-action btn-sm btn-primary" id="btn-deduplicate-all">
                🧹 Xóa toàn bộ câu trùng (${duplicateCount})
              </button>
            </div>
          </div>
        `
            : ''
        }

        <!-- Quick Filter Bar -->
        <div class="sr-filter-toolbar" role="tablist" aria-label="Bộ lọc câu hỏi rà soát">
          <button type="button" role="tab" class="filter-pill ${this.activeFilter === 'all' ? 'active' : ''}" data-filter="all">
            Tất cả (${total})
          </button>
          <button type="button" role="tab" class="filter-pill ${this.activeFilter === 'missing_answer' ? 'active' : ''} ${missingCount > 0 ? 'pill-warn' : ''}" data-filter="missing_answer">
            Thiếu đáp án (${missingCount})
          </button>
          <button type="button" role="tab" class="filter-pill ${this.activeFilter === 'duplicates' ? 'active' : ''} ${duplicateCount > 0 ? 'pill-dup' : ''}" data-filter="duplicates">
            Trùng lặp (${duplicateCount})
          </button>
          <button type="button" role="tab" class="filter-pill ${this.activeFilter === 'multi_select' ? 'active' : ''}" data-filter="multi_select">
            Chọn nhiều (${multiSelectQuestions.length})
          </button>
          <button type="button" role="tab" class="filter-pill ${this.activeFilter === 'code_or_math' ? 'active' : ''}" data-filter="code_or_math">
            Có code/công thức (${codeMathQuestions.length})
          </button>
        </div>

        <!-- Inline Quick Key Import Panel (hidden until toggled) -->
        <div id="sr-quick-key-panel" class="sr-quick-key-panel" style="display: none;">
          <label for="sr-quick-key-input" class="review-field-label">
            Dán chuỗi đáp án A–F (hỗ trợ nhiều đáp án, VD: <code>1A 2BD 3C 4AEF</code> hoặc <code>ABCEF...</code>):
          </label>
          <div class="sr-quick-key-row">
            <input type="text" id="sr-quick-key-input" class="sr-quick-key-input" placeholder="1A 2BD 3C 4AEF..." />
            <button type="button" class="btn-action btn-primary btn-sm" id="btn-sr-apply-quick-key">Áp dụng</button>
            <button type="button" class="btn-action btn-sm" id="btn-sr-close-quick-key">Đóng</button>
          </div>
        </div>

        <!-- Split Screen Container -->
        <div class="smart-review-split-grid">
          <div class="smart-review-raw-pane" id="smart-review-raw-pane">
            <div class="raw-pane-toolbar">
              <span class="raw-pane-label">📄 Văn bản gốc (bấm để đối chiếu)</span>
            </div>
            <div class="raw-text-content" id="smart-review-raw-text">
              ${this.renderRawAnchors()}
            </div>
          </div>

          <div class="smart-review-cards-pane" id="smart-review-cards-container">
            ${
              visibleQuestions.length === 0
                ? `<div class="empty-filter-state">Không có câu hỏi nào khớp với bộ lọc hiện tại.</div>`
                : visibleQuestions
                    .map((q) => {
                      const arrIdx = allQuestions.indexOf(q);
                      const dupState = dupAnalysis.duplicateIndices.has(arrIdx)
                        ? 'duplicate'
                        : dupAnalysis.keptDuplicateOriginals.has(arrIdx)
                          ? 'kept'
                          : 'unique';
                      return this.renderQuestionCard(q, dupState);
                    })
                    .join('')
            }
          </div>
        </div>

        <div class="smart-review-footer">
          <div class="footer-stats">
            <span>Hợp lệ: <strong>${total - missingCount}/${total}</strong> câu</span>
          </div>
          <div class="footer-actions">
            <button type="button" class="btn-action" id="btn-cancel-smart-review">Hủy</button>
            <button type="button" class="btn-action ${missingCount > 0 ? 'btn-save-missing-warn' : 'btn-primary'} btn-save-exam" id="btn-confirm-smart-review">
              ${
                missingCount > 0
                  ? `💾 Lưu (còn ${missingCount} câu thiếu đáp án)`
                  : `💾 Lưu vào thư viện & Bắt đầu (${total} câu)`
              }
            </button>
          </div>
        </div>
      </div>
    `;

    this.modalEl.innerHTML = html;
    this.bindEvents();
    this.renderAllPreviews();
  }

  private renderRawAnchors(): string {
    if (!this.rawText) return '<pre><code>Không có văn bản gốc.</code></pre>';
    if (!this.currentExam || this.currentExam.questions.length === 0) {
      return `<pre><code>${escapeHtml(this.rawText)}</code></pre>`;
    }

    const lines = this.rawText.split('\n');
    let currentAnchorIdx = 1;
    const anchorLines: Record<number, string[]> = {};

    lines.forEach((line) => {
      const match = line.match(/^(?:(?:Câu\s*hỏi|Câu|Question|Bài|Q)\s*(\d+)|\b(\d+)[\.:\)])/i);
      if (match) {
        const foundNum = parseInt(match[1] || match[2] || '', 10);
        if (!isNaN(foundNum)) currentAnchorIdx = foundNum;
      }
      if (!anchorLines[currentAnchorIdx]) anchorLines[currentAnchorIdx] = [];
      anchorLines[currentAnchorIdx]!.push(line);
    });

    return Object.keys(anchorLines)
      .map((keyStr) => {
        const idx = parseInt(keyStr, 10);
        const chunkText = anchorLines[idx]!.join('\n');
        return `
          <div class="raw-question-anchor" id="raw-anchor-${idx}" data-question-index="${idx}">
            <div class="anchor-label">Câu ${idx}</div>
            <pre><code>${escapeHtml(chunkText)}</code></pre>
          </div>
        `;
      })
      .join('');
  }

  private renderQuestionCard(q: Question, dupState: 'unique' | 'kept' | 'duplicate' = 'unique'): string {
    const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
    const hasAnswer =
      q.type === 'short_answer' ? !!q.shortAnswerKey?.trim() : q.correctAnswer && q.correctAnswer.length > 0;
    const isMulti = this.isMultiSelect(q);
    const safeImgSrc = sanitizeSafeUrl(q.mediaUrl || q.imageUrl || '');

    return `
      <div class="review-question-card ${!hasAnswer ? 'card-has-error' : ''} ${dupState === 'duplicate' ? 'card-is-duplicate' : ''} ${this.activeCardIndex === q.index ? 'active-inspected' : ''}"
           id="review-card-${q.index}" data-q-index="${q.index}" tabindex="0">
        <div class="review-card-header">
          <div class="review-card-index-pill">
            <span>Câu ${q.index}</span>
            <span class="badge-type-pill">${isMulti ? 'Chọn nhiều' : 'Chọn 1'}</span>
            ${
              dupState === 'duplicate'
                ? `<span class="badge-dup-pill">🔁 Trùng lặp</span>`
                : dupState === 'kept'
                  ? `<span class="badge-dup-kept-pill">★ Bản giữ lại</span>`
                  : ''
            }
            ${
              !hasAnswer
                ? `<span class="badge-error-pill">⚠ Thiếu đáp án</span>`
                : `<span class="badge-success-pill">✓ ${q.correctAnswer.map((i) => letters[i] || String(i + 1)).join(', ')}</span>`
            }
          </div>
          <div class="review-card-actions">
            <select class="select-q-type" data-action="change-type" data-q-index="${q.index}" aria-label="Loại câu hỏi">
              <option value="single" ${!isMulti ? 'selected' : ''}>1 đáp án (A–F)</option>
              <option value="multiple" ${isMulti ? 'selected' : ''}>Nhiều đáp án (A–F)</option>
            </select>
            ${
              q.index > 1
                ? `<button type="button" class="btn-card-tool" data-action="merge" data-index="${q.index}" title="Gộp vào câu trên">🔗 Gộp lên</button>`
                : ''
            }
            <button type="button" class="btn-card-tool btn-delete-q" data-action="delete" data-index="${q.index}" title="Xóa câu">🗑</button>
          </div>
        </div>

        <div class="review-question-body">
          <div class="review-editable-text question-text-editable" contenteditable="true" data-index="${q.index}">${escapeHtml(q.text)}</div>
          <div class="live-math-preview-box" id="math-preview-q-${q.index}"></div>
        </div>

        ${
          q.codeSnippet?.code && !/```/.test(q.text)
            ? `<div class="review-code-preview">${sanitizeHtml(CodeRenderer.renderCodeBlock(q.codeSnippet.code, q.codeSnippet.language || 'c'))}</div>`
            : ''
        }

        ${
          safeImgSrc
            ? `<div class="review-image-attachment">
                <img src="${escapeHtml(safeImgSrc)}" alt="Ảnh đính kèm câu ${q.index}" class="review-attached-img" />
                <button type="button" class="btn-remove-attachment" data-action="remove-img" data-q-index="${q.index}">Xóa ảnh</button>
              </div>`
            : ''
        }

        <div class="review-options-list">
          ${q.options
            .map((opt, optIdx) => {
              const letter = letters[optIdx] ?? String(optIdx + 1);
              const isCorrect = q.correctAnswer && q.correctAnswer.includes(optIdx);
              return `
                <div class="review-option-row ${isCorrect ? 'option-row-correct' : ''}">
                  <button type="button" class="opt-toggle-badge ${isCorrect ? 'active-correct' : ''}" data-action="toggle-ans" data-q-index="${q.index}" data-opt-index="${optIdx}" title="Bấm để chọn đáp án đúng ${letter}">
                    ${letter}
                  </button>
                  <div class="review-editable-text option-text-editable" contenteditable="true" data-q-index="${q.index}" data-opt-index="${optIdx}">${escapeHtml(opt)}</div>
                  ${
                    q.options.length > 2
                      ? `<button type="button" class="btn-remove-opt" data-action="remove-opt" data-q-index="${q.index}" data-opt-index="${optIdx}" title="Xóa lựa chọn">&times;</button>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>

        <div class="review-card-footer-tools">
          ${
            q.options.length < 6
              ? `<button type="button" class="btn-add-opt" data-action="add-opt" data-q-index="${q.index}">+ Thêm lựa chọn (${letters[q.options.length]})</button>`
              : ''
          }
          ${
            q.explanation
              ? `<div class="review-explanation-preview"><strong>Giải thích:</strong> ${escapeHtml(q.explanation)}</div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    if (!this.modalEl || !this.currentExam) return;

    this.modalEl.querySelector('#btn-close-smart-review')?.addEventListener('click', () => this.close());
    this.modalEl.querySelector('#btn-cancel-smart-review')?.addEventListener('click', () => this.close());

    const titleInput = this.modalEl.querySelector('#sr-exam-title-input') as HTMLInputElement | null;
    titleInput?.addEventListener('input', () => {
      if (this.currentExam) {
        this.currentExam.title = titleInput.value;
      }
    });

    const courseInput = this.modalEl.querySelector('#sr-course-code-input') as HTMLInputElement | null;
    courseInput?.addEventListener('input', () => {
      if (this.currentExam) {
        const val = courseInput.value.trim();
        this.currentExam.courseCode = val || undefined;
        this.currentExam.subject = val || 'FE';
      }
    });

    this.modalEl.querySelector('#btn-confirm-smart-review')?.addEventListener('click', () => {
      this.updateValidationWarnings();
      if (this.currentExam) {
        if (this.currentExam.questions.length === 0) {
          themeManager.showToast('Bộ đề phải có ít nhất 1 câu hỏi để lưu.');
          return;
        }
        const missingAnsCount = this.currentExam.questions.filter((q) =>
          q.type === 'short_answer' ? !q.shortAnswerKey?.trim() : !q.correctAnswer || q.correctAnswer.length === 0
        ).length;
        if (missingAnsCount > 0) {
          const proceed = window.confirm(
            `Bộ đề vẫn còn ${missingAnsCount}/${this.currentExam.questions.length} câu chưa có đáp án đúng.\nBạn vẫn muốn lưu vào thư viện?`
          );
          if (!proceed) return;
        }
        this.currentExam.title = this.currentExam.title.trim() || 'Đề ôn tập FE';
        const code =
          this.currentExam.courseCode?.trim() ||
          detectFptCourseCode(this.currentExam.title) ||
          this.currentExam.subject ||
          'FE';
        this.currentExam.courseCode = code;
        this.currentExam.subject = code;
        this.currentExam.totalQuestions = this.currentExam.questions.length;
        this.currentExam.updatedAt = new Date().toISOString();
        this.onConfirmCallback?.(this.currentExam);
        this.close();
      }
    });

    this.modalEl.querySelector('#btn-jump-next-error')?.addEventListener('click', () => this.jumpToNextError());
    this.modalEl.querySelector('#btn-deduplicate-all')?.addEventListener('click', () => this.removeAllDuplicates());

    // Inline Quick Key Panel
    const quickKeyPanel = this.modalEl.querySelector('#sr-quick-key-panel') as HTMLElement | null;
    const quickKeyInput = this.modalEl.querySelector('#sr-quick-key-input') as HTMLInputElement | null;
    this.modalEl.querySelector('#btn-quick-key-import')?.addEventListener('click', () => {
      if (quickKeyPanel) {
        quickKeyPanel.style.display = quickKeyPanel.style.display === 'none' ? 'block' : 'none';
        if (quickKeyPanel.style.display === 'block') quickKeyInput?.focus();
      }
    });
    this.modalEl.querySelector('#btn-sr-close-quick-key')?.addEventListener('click', () => {
      if (quickKeyPanel) quickKeyPanel.style.display = 'none';
    });
    this.modalEl.querySelector('#btn-sr-apply-quick-key')?.addEventListener('click', () => {
      if (quickKeyInput?.value.trim()) {
        this.applyQuickKeyString(quickKeyInput.value);
      }
    });
    quickKeyInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && quickKeyInput.value.trim()) {
        e.preventDefault();
        this.applyQuickKeyString(quickKeyInput.value);
      }
    });

    // Filter pills
    this.modalEl.querySelectorAll('.filter-pill').forEach((pill) => {
      pill.addEventListener('click', (e) => {
        const filter = (e.currentTarget as HTMLElement).getAttribute('data-filter') as FilterType;
        if (filter) {
          this.activeFilter = filter;
          this.render();
        }
      });
    });

    // Card sync & paste
    this.modalEl.querySelectorAll('.review-question-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        const qIdx = parseInt((e.currentTarget as HTMLElement).getAttribute('data-q-index') ?? '', 10);
        if (!isNaN(qIdx)) this.syncScrollToRawAnchor(qIdx);
      });
      card.addEventListener('paste', (e: Event) => {
        const clipEvent = e as ClipboardEvent;
        const qIdx = parseInt((card as HTMLElement).getAttribute('data-q-index') ?? '', 10);
        if (!isNaN(qIdx) && clipEvent.clipboardData?.items) {
          this.handleClipboardImagePaste(clipEvent, qIdx);
        }
      });
    });

    this.modalEl.querySelectorAll('.raw-question-anchor').forEach((anchor) => {
      anchor.addEventListener('click', (e) => {
        const qIdx = parseInt((e.currentTarget as HTMLElement).getAttribute('data-question-index') ?? '', 10);
        if (!isNaN(qIdx)) this.syncScrollToQuestionCard(qIdx);
      });
    });

    this.modalEl.querySelectorAll('[data-action="toggle-ans"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const target = e.currentTarget as HTMLElement;
        const qIdx = parseInt(target.getAttribute('data-q-index') ?? '', 10);
        const optIdx = parseInt(target.getAttribute('data-opt-index') ?? '', 10);
        if (!isNaN(qIdx) && !isNaN(optIdx)) this.toggleCorrectAnswer(qIdx, optIdx);
      });
    });

    this.modalEl.querySelectorAll('[data-action="change-type"]').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const target = e.target as HTMLSelectElement;
        const qIdx = parseInt(target.getAttribute('data-q-index') ?? '', 10);
        const newType = target.value as 'single' | 'multiple';
        if (!isNaN(qIdx) && this.currentExam) {
          const q = this.currentExam.questions.find((item) => item.index === qIdx);
          if (q) {
            if (!Array.isArray(q.correctAnswer)) q.correctAnswer = [];
            q.type = newType;
            if (newType === 'single' && q.correctAnswer.length > 1) {
              q.correctAnswer = [q.correctAnswer[0]!];
              q.expectedAnswerCount = undefined;
            }
            this.render();
          }
        }
      });
    });

    this.modalEl.querySelectorAll('.question-text-editable').forEach((el) => {
      el.addEventListener('input', (e) => {
        const target = e.currentTarget as HTMLElement;
        const qIdx = parseInt(target.getAttribute('data-index') ?? '', 10);
        const text = target.innerText;
        this.updateLiveMathPreview(qIdx, text);
        const q = this.currentExam?.questions.find((item) => item.index === qIdx);
        if (q) q.text = text.trim();
      });
    });

    this.modalEl.querySelectorAll('.option-text-editable').forEach((el) => {
      el.addEventListener('blur', (e) => {
        const target = e.currentTarget as HTMLElement;
        const qIdx = parseInt(target.getAttribute('data-q-index') ?? '', 10);
        const optIdx = parseInt(target.getAttribute('data-opt-index') ?? '', 10);
        const q = this.currentExam?.questions.find((item) => item.index === qIdx);
        if (q && q.options[optIdx] !== undefined) q.options[optIdx] = target.innerText.trim();
      });
    });

    this.modalEl.querySelectorAll('[data-action="add-opt"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const qIdx = parseInt((e.currentTarget as HTMLElement).getAttribute('data-q-index') ?? '', 10);
        const q = this.currentExam?.questions.find((item) => item.index === qIdx);
        if (q && q.options.length < 6) {
          q.options.push(`Phương án ${String.fromCharCode(65 + q.options.length)}`);
          this.render();
        }
      });
    });

    this.modalEl.querySelectorAll('[data-action="remove-opt"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const target = e.currentTarget as HTMLElement;
        const qIdx = parseInt(target.getAttribute('data-q-index') ?? '', 10);
        const optIdx = parseInt(target.getAttribute('data-opt-index') ?? '', 10);
        const q = this.currentExam?.questions.find((item) => item.index === qIdx);
        if (q && q.options.length > 2) {
          q.options.splice(optIdx, 1);
          q.correctAnswer = q.correctAnswer
            .filter((ans) => ans !== optIdx)
            .map((ans) => (ans > optIdx ? ans - 1 : ans));
          this.render();
        }
      });
    });

    this.modalEl.querySelectorAll('[data-action="remove-img"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const qIdx = parseInt((e.currentTarget as HTMLElement).getAttribute('data-q-index') ?? '', 10);
        const q = this.currentExam?.questions.find((item) => item.index === qIdx);
        if (q) {
          q.mediaUrl = undefined;
          q.imageUrl = undefined;
          this.render();
        }
      });
    });

    this.modalEl.querySelectorAll('[data-action="merge"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const qIdx = parseInt((e.currentTarget as HTMLElement).getAttribute('data-index') ?? '', 10);
        if (!isNaN(qIdx) && qIdx > 1) this.mergeWithPrevious(qIdx);
      });
    });

    this.modalEl.querySelectorAll('[data-action="delete"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const qIdx = parseInt((e.currentTarget as HTMLElement).getAttribute('data-index') ?? '', 10);
        if (!isNaN(qIdx)) this.deleteQuestion(qIdx);
      });
    });
  }

  public applyQuickKeyString(input: string): number {
    if (!this.currentExam) return 0;
    const keyMap = parseQuickAnswerKey(input, 1);
    let assignedCount = 0;

    for (const [qNumStr, indices] of Object.entries(keyMap)) {
      const qNum = parseInt(qNumStr, 10);
      const q = this.currentExam.questions.find((item) => item.index === qNum);
      if (q && q.type !== 'short_answer') {
        const valid = indices.filter((i) => i < q.options.length);
        if (valid.length > 0) {
          q.correctAnswer = valid;
          if (valid.length > 1) {
            q.type = 'multiple';
            q.expectedAnswerCount = valid.length;
          } else {
            q.type = 'single';
            q.expectedAnswerCount = undefined;
          }
          assignedCount++;
        }
      }
    }

    if (assignedCount > 0) {
      themeManager.showToast(`✓ Đã cập nhật đáp án cho ${assignedCount} câu hỏi!`);
      this.render();
    } else {
      themeManager.showToast('⚠ Không nhận diện được chuỗi đáp án A–F hợp lệ.');
    }
    return assignedCount;
  }

  public toggleCorrectAnswer(questionIndex: number, optionIndex: number): void {
    if (!this.currentExam) return;
    const q = this.currentExam.questions.find((item) => item.index === questionIndex);
    if (!q) return;
    if (!Array.isArray(q.correctAnswer)) q.correctAnswer = [];

    if (q.type === 'multiple') {
      const idx = q.correctAnswer.indexOf(optionIndex);
      if (idx !== -1) q.correctAnswer.splice(idx, 1);
      else q.correctAnswer = [...q.correctAnswer, optionIndex].sort((a, b) => a - b);
      q.expectedAnswerCount = q.correctAnswer.length > 1 ? q.correctAnswer.length : undefined;
    } else {
      q.correctAnswer = [optionIndex];
    }
    this.render();
  }

  public mergeWithPrevious(questionIndex: number): void {
    if (!this.currentExam || questionIndex <= 1) return;
    const curIdx = this.currentExam.questions.findIndex((q) => q.index === questionIndex);
    if (curIdx <= 0) return;
    const prevQ = this.currentExam.questions[curIdx - 1]!;
    const curQ = this.currentExam.questions[curIdx]!;
    prevQ.text += `\n${curQ.text}`;
    if (curQ.options.length > 0) {
      prevQ.options = [...prevQ.options, ...curQ.options].slice(0, 6);
    }
    if (curQ.mediaUrl && !prevQ.mediaUrl) prevQ.mediaUrl = curQ.mediaUrl;
    this.currentExam.questions.splice(curIdx, 1);
    this.render();
  }

  public removeAllDuplicates(): number {
    if (!this.currentExam) return 0;
    const result = deduplicateQuestions(this.currentExam.questions);
    if (result.removedCount === 0) {
      themeManager.showToast('Không còn câu hỏi trùng lặp.');
      return 0;
    }
    this.currentExam.questions = result.questions;
    this.currentExam.totalQuestions = result.questions.length;
    if (this.activeFilter === 'duplicates') {
      this.activeFilter = 'all';
    }
    themeManager.showToast(`✓ Đã xóa ${result.removedCount} câu trùng lặp (giữ lại bản đầy đủ nhất)!`);
    this.render();
    return result.removedCount;
  }

  public deleteQuestion(questionIndex: number): void {
    if (!this.currentExam) return;
    if (this.currentExam.questions.length <= 1) {
      themeManager.showToast('Bộ đề cần giữ lại tối thiểu 1 câu hỏi.');
      return;
    }
    const idx = this.currentExam.questions.findIndex((q) => q.index === questionIndex);
    if (idx !== -1) {
      this.currentExam.questions.splice(idx, 1);
      this.render();
    }
  }

  public jumpToNextError(): void {
    if (!this.currentExam) return;
    const errQ = this.currentExam.questions.find(
      (q) => !q.correctAnswer || q.correctAnswer.length === 0
    );
    if (!errQ) return;
    if (this.activeFilter !== 'all' && this.activeFilter !== 'missing_answer') {
      this.activeFilter = 'missing_answer';
      this.render();
    }
    const card = document.getElementById(`review-card-${errQ.index}`);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('card-highlight-pulse');
      setTimeout(() => card.classList.remove('card-highlight-pulse'), 1500);
      this.syncScrollToRawAnchor(errQ.index);
    }
  }

  public syncScrollToRawAnchor(questionIndex: number): void {
    this.activeCardIndex = questionIndex;
    const anchor = document.getElementById(`raw-anchor-${questionIndex}`);
    if (anchor) {
      anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.querySelectorAll('.raw-question-anchor').forEach((el) => el.classList.remove('anchor-active'));
      anchor.classList.add('anchor-active');
    }
  }

  public syncScrollToQuestionCard(questionIndex: number): void {
    const card = document.getElementById(`review-card-${questionIndex}`);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.querySelectorAll('.review-question-card').forEach((el) => el.classList.remove('active-inspected'));
      card.classList.add('active-inspected');
    }
  }

  public handleClipboardImagePaste(e: ClipboardEvent, questionIndex: number): void {
    const items = e.clipboardData?.items;
    if (!items || !this.currentExam) return;

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = (loadEvent) => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            const maxW = 900;
            let w = img.width;
            let h = img.height;
            if (w > maxW) {
              h = Math.round((h * maxW) / w);
              w = maxW;
            }
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0, w, h);
              const webpData = canvas.toDataURL('image/webp', 0.85);
              const targetQ = this.currentExam?.questions.find((q) => q.index === questionIndex);
              if (targetQ) {
                targetQ.mediaUrl = webpData;
                targetQ.imageUrl = webpData;
                this.render();
              }
            }
          };
          img.src = loadEvent.target?.result as string;
        };
        reader.readAsDataURL(file);
        break;
      }
    }
  }

  private renderAllPreviews(): void {
    if (!this.currentExam) return;
    this.currentExam.questions.forEach((q) => this.updateLiveMathPreview(q.index, q.text));
  }

  private updateLiveMathPreview(questionIndex: number, text: string): void {
    const previewEl = document.getElementById(`math-preview-q-${questionIndex}`);
    if (!previewEl) return;

    if (text.includes('$') || text.includes('```') || text.includes('\\frac') || text.includes('\\sqrt')) {
      previewEl.style.display = 'block';
      previewEl.innerHTML = sanitizeHtml(
        `<span class="math-preview-tag">Xem trước:</span> ${KaTeXRenderer.renderTextWithMath(
          CodeRenderer.parseMarkdownCodeBlocks(text)
        )}`
      );
    } else {
      previewEl.style.display = 'none';
      previewEl.innerHTML = '';
    }
  }
}

export const smartReviewEditor = new SmartReviewEditor();
