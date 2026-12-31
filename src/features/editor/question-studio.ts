/**
 * src/features/editor/question-studio.ts
 * Lean FPT FE Question Studio:
 * - Interactive Answer Matrix (2–6 options A–F, single & multi-select)
 * - Quick Key String Importer ("1A 2BD 3C 4AEF" or "ABCD...")
 * - Detailed Question Editor with live KaTeX & Code preview
 * - Course code metadata & JSON/TXT backup export
 */

import type { Exam, Question, QuestionType } from '../../shared/types';
import { KaTeXRenderer } from '../../shared/renderers/katex';
import { CodeRenderer } from '../../shared/renderers/code';
import { escapeHtml, sanitizeHtml } from '../../shared/security/sanitizer';
import { localDB } from '../../shared/db/dexie-db';
import { detectFptCourseCode } from '../../shared/sample-banks';
import { themeManager } from '../theme/theme-manager';

/**
 * Parses quick key strings supporting A–F and multi-select:
 * - Numbered: "1A 2BD 3C 4AEF", "1. A,C 2: B", "Câu 1: D, E"
 * - Continuous single letters: "ABCDEF..."
 */
export function parseQuickAnswerKey(
  input: string,
  startNum: number = 1
): Record<number, number[]> {
  const result: Record<number, number[]> = {};
  const text = input.trim();
  if (!text) return result;

  const letterToIdx = (ch: string): number => ch.toUpperCase().charCodeAt(0) - 65;

  // Format 1: explicit numbered pairs supporting multiple letters per question:
  // "1A 2BD 3C 4AEF", "1. A, C", "Câu 2: B, D"
  const regexExplicit = /(?:câu|q|question)?\s*(\d+)\s*[:.\-=_)]*\s*([A-Fa-f](?:[\s,/&+]*[A-Fa-f])*)(?=\s|$|;|,|\d)/gi;
  let match: RegExpExecArray | null;
  let foundExplicit = false;

  while ((match = regexExplicit.exec(text)) !== null) {
    foundExplicit = true;
    const qNum = parseInt(match[1] || '0', 10);
    const rawLetters = (match[2] || '').toUpperCase().replace(/[^A-F]/g, '');
    const indices = Array.from(new Set(rawLetters.split('').map(letterToIdx)))
      .filter((n) => n >= 0 && n <= 5)
      .sort((a, b) => a - b);

    if (qNum > 0 && indices.length > 0) {
      result[qNum] = indices;
    }
  }

  // Format 2: continuous sequence of single letters (e.g. "ABCEFAD")
  if (!foundExplicit) {
    const cleanLetters = text.replace(/[^A-Fa-f]/g, '').toUpperCase();
    for (let i = 0; i < cleanLetters.length; i++) {
      const qNum = startNum + i;
      const optIdx = letterToIdx(cleanLetters[i]!);
      if (optIdx >= 0 && optIdx <= 5) {
        result[qNum] = [optIdx];
      }
    }
  }

  return result;
}

export class QuestionStudio {
  private currentExam: Exam | null = null;
  private currentQuestions: Question[] = [];
  private activeQuestionIndex = 0;
  private currentViewMode: 'matrix' | 'detail' | 'source' = 'matrix';
  private currentMatrixFilter: 'all' | 'unanswered' | 'answered' = 'all';
  private onApplyCallback: ((exam: Exam) => void) | null = null;
  private rawSourceText = '';
  private isInitialized = false;

  public getViewMode(): 'matrix' | 'detail' | 'source' {
    return this.currentViewMode;
  }

  public init(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;
    this.bindStaticListeners();
  }

  public open(exam?: Exam | null, onApply?: (updatedExam: Exam) => void, rawSource?: string): void {
    this.init();

    if (exam && exam.questions && exam.questions.length > 0) {
      this.currentExam = structuredClone(exam);
      this.currentQuestions = this.currentExam.questions;
    } else {
      const now = new Date().toISOString();
      const newExam: Exam = {
        id: `exam_studio_${Date.now()}`,
        title: 'Đề ôn tập FE mới',
        description: 'Đề thi biên tập cục bộ bằng OmniQuiz FE',
        subject: 'PRF192',
        courseCode: 'PRF192',
        sourceType: 'studio',
        durationMinutes: 60,
        totalQuestions: 1,
        createdAt: now,
        updatedAt: now,
        questions: [this.createBlankQuestion(1)],
      };
      this.currentExam = newExam;
      this.currentQuestions = newExam.questions;
    }

    this.activeQuestionIndex = 0;
    this.onApplyCallback = onApply || null;
    this.rawSourceText = rawSource || this.questionsToTxt(this.currentQuestions);

    const modal = document.getElementById('question-studio-modal');
    if (!modal) return;
    modal.style.display = 'flex';

    const titleInp = document.getElementById('studio-exam-title-input') as HTMLInputElement | null;
    if (titleInp && this.currentExam) titleInp.value = this.currentExam.title;

    const codeInp = document.getElementById('studio-course-code-input') as HTMLInputElement | null;
    if (codeInp && this.currentExam) {
      codeInp.value = this.currentExam.courseCode || this.currentExam.subject || '';
    }

    const unansweredCount = this.countUnanswered();
    if (unansweredCount > 0) {
      this.showReviewBanner(unansweredCount, this.currentQuestions.length);
    } else {
      this.hideReviewBanner();
    }

    this.switchView('matrix');
    this.updateHeaderStats();
    this.renderAnswerMatrix();
    this.renderQuestionList();
    this.loadQuestionDetail(this.activeQuestionIndex);
    this.updateSourceView();
  }

  public close(): void {
    const modal = document.getElementById('question-studio-modal');
    if (modal) modal.style.display = 'none';
    this.closeQuickKeyModal();
  }

  private countUnanswered(): number {
    return this.currentQuestions.filter((q) => {
      if (q.type === 'short_answer') {
        return !q.shortAnswerKey || !q.shortAnswerKey.trim();
      }
      return !q.correctAnswer || q.correctAnswer.length === 0;
    }).length;
  }

  private updateHeaderStats(): void {
    const total = this.currentQuestions.length;
    const unanswered = this.countUnanswered();
    const answered = total - unanswered;
    const completeness = total > 0 ? Math.round((answered / total) * 100) : 0;

    const countEl = document.getElementById('studio-total-count');
    if (countEl) countEl.textContent = `${total} câu hỏi`;

    const badgeEl = document.getElementById('studio-status-badge');
    if (badgeEl) {
      if (unanswered === 0) {
        badgeEl.className = 'studio-health-badge status-ok';
        badgeEl.textContent = '✓ Đầy đủ đáp án';
      } else {
        badgeEl.className = 'studio-health-badge status-warn';
        badgeEl.textContent = `⚠ Còn ${unanswered} câu thiếu đáp án`;
      }
    }

    const compText = document.getElementById('studio-completeness-text');
    if (compText) {
      compText.textContent = `Hoàn thiện: ${completeness}% (${answered}/${total})`;
    }

    const tabMatrixCount = document.getElementById('badge-matrix-count');
    if (tabMatrixCount) tabMatrixCount.textContent = `${answered}/${total}`;

    const fAll = document.getElementById('studio-filter-all-count');
    const fUn = document.getElementById('studio-filter-unanswered-count');
    const fAns = document.getElementById('studio-filter-answered-count');
    if (fAll) fAll.textContent = String(total);
    if (fUn) fUn.textContent = String(unanswered);
    if (fAns) fAns.textContent = String(answered);
  }

  private showReviewBanner(unanswered: number, total: number): void {
    const banner = document.getElementById('studio-review-banner');
    if (!banner) return;
    banner.style.display = 'flex';
    const titleEl = document.getElementById('studio-review-title');
    if (titleEl) {
      titleEl.textContent = `Còn ${unanswered}/${total} câu chưa có đáp án đúng`;
    }
  }

  private hideReviewBanner(): void {
    const banner = document.getElementById('studio-review-banner');
    if (banner) banner.style.display = 'none';
  }

  public switchView(viewMode: 'matrix' | 'detail' | 'source'): void {
    this.currentViewMode = viewMode;

    document.querySelectorAll('.studio-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewMode);
    });

    const matrixPane = document.getElementById('studio-matrix-pane');
    const detailPane = document.getElementById('studio-detail-pane');
    const sourcePane = document.getElementById('studio-source-pane');

    if (matrixPane) matrixPane.style.display = viewMode === 'matrix' ? 'flex' : 'none';
    if (detailPane) detailPane.style.display = viewMode === 'detail' ? 'flex' : 'none';
    if (sourcePane) sourcePane.style.display = viewMode === 'source' ? 'flex' : 'none';

    if (viewMode === 'matrix') {
      this.renderAnswerMatrix();
    } else if (viewMode === 'detail') {
      this.renderQuestionList();
      this.loadQuestionDetail(this.activeQuestionIndex);
    } else {
      this.updateSourceView();
    }
  }

  public renderAnswerMatrix(filter = this.currentMatrixFilter, searchKeyword = ''): void {
    const grid = document.getElementById('studio-matrix-grid');
    if (!grid) return;

    grid.innerHTML = '';
    this.currentMatrixFilter = filter;
    const kw = searchKeyword.trim().toLowerCase();

    this.currentQuestions.forEach((q, idx) => {
      const isUnanswered = !q.correctAnswer || q.correctAnswer.length === 0;
      if (filter === 'unanswered' && !isUnanswered) return;
      if (filter === 'answered' && isUnanswered) return;
      if (kw && !((q.text || '').toLowerCase().includes(kw) || `câu ${idx + 1}`.includes(kw))) {
        return;
      }

      const row = document.createElement('div');
      row.className = `matrix-row ${isUnanswered ? 'needs-answer' : 'has-answer'}`;

      const snippet = (this.stripMathTags(q.text || '') || '(Chưa có nội dung)').slice(0, 72);
      const selectedLetters = (q.correctAnswer || []).map((a) => String.fromCharCode(65 + a)).join(', ');

      const leftDiv = document.createElement('div');
      leftDiv.className = 'matrix-row-left';
      leftDiv.innerHTML = `
        <span class="matrix-q-number">Câu ${idx + 1}</span>
        <span class="matrix-q-snippet" title="${escapeHtml(q.text || '')}">${escapeHtml(snippet)}</span>
        <span id="matrix-badge-${idx}" class="${isUnanswered ? 'matrix-badge-missing' : 'matrix-badge-ok'}">
          ${isUnanswered ? '⚠ Thiếu ĐA' : `✓ ${selectedLetters}`}
        </span>
      `;
      leftDiv.querySelector('.matrix-q-snippet')?.addEventListener('click', () => {
        this.activeQuestionIndex = idx;
        this.switchView('detail');
      });

      const rightDiv = document.createElement('div');
      rightDiv.className = 'matrix-row-right';

      const pillsContainer = document.createElement('div');
      pillsContainer.className = 'matrix-options-pills';

      const numOpts = Math.min(6, Math.max(2, q.options?.length || 4));
      for (let optIdx = 0; optIdx < numOpts; optIdx++) {
        const letter = String.fromCharCode(65 + optIdx);
        const isSelected = (q.correctAnswer || []).includes(optIdx);
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `matrix-opt-pill ${isSelected ? 'active' : ''}`;
        pill.dataset.opt = String(optIdx);
        pill.textContent = letter;
        pill.title = `Đáp án ${letter} cho Câu ${idx + 1}`;
        pill.addEventListener('click', (e) => {
          e.stopPropagation();
          this.handleMatrixPillClick(idx, optIdx, row, pillsContainer);
        });
        pillsContainer.appendChild(pill);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-action btn-sm';
      editBtn.title = `Sửa chi tiết Câu ${idx + 1}`;
      editBtn.textContent = '✏️';
      editBtn.addEventListener('click', () => {
        this.activeQuestionIndex = idx;
        this.switchView('detail');
      });

      rightDiv.appendChild(pillsContainer);
      rightDiv.appendChild(editBtn);
      row.appendChild(leftDiv);
      row.appendChild(rightDiv);
      grid.appendChild(row);
    });

    this.updateHeaderStats();
  }

  private handleMatrixPillClick(
    qIdx: number,
    optIdx: number,
    rowEl: HTMLElement,
    pillsContainer: HTMLElement
  ): void {
    const q = this.currentQuestions[qIdx];
    if (!q) return;

    if (q.type === 'multiple') {
      const idx = q.correctAnswer.indexOf(optIdx);
      if (idx > -1) q.correctAnswer.splice(idx, 1);
      else q.correctAnswer = [...q.correctAnswer, optIdx].sort((a, b) => a - b);
    } else {
      q.correctAnswer = [optIdx];
    }

    const isUnanswered = q.correctAnswer.length === 0;
    pillsContainer.querySelectorAll<HTMLButtonElement>('.matrix-opt-pill').forEach((btn) => {
      const bOpt = parseInt(btn.dataset.opt || '-1', 10);
      btn.classList.toggle('active', q.correctAnswer.includes(bOpt));
    });

    rowEl.className = `matrix-row ${isUnanswered ? 'needs-answer' : 'has-answer'}`;
    const badgeEl = document.getElementById(`matrix-badge-${qIdx}`);
    if (badgeEl) {
      const letters = q.correctAnswer.map((a) => String.fromCharCode(65 + a)).join(', ');
      badgeEl.className = isUnanswered ? 'matrix-badge-missing' : 'matrix-badge-ok';
      badgeEl.textContent = isUnanswered ? '⚠ Thiếu ĐA' : `✓ ${letters}`;
    }

    this.updateHeaderStats();
    if (this.countUnanswered() === 0) this.hideReviewBanner();
  }

  public openQuickKeyModal(): void {
    const modal = document.getElementById('quick-key-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    const txt = document.getElementById('input-quick-key-text') as HTMLTextAreaElement | null;
    if (txt) {
      txt.value = '';
      txt.focus();
    }
    const start = document.getElementById('input-quick-key-start') as HTMLInputElement | null;
    if (start) start.value = '1';
  }

  public closeQuickKeyModal(): void {
    const modal = document.getElementById('quick-key-modal');
    if (modal) modal.style.display = 'none';
  }

  public applyQuickKeyString(): void {
    const txtEl = document.getElementById('input-quick-key-text') as HTMLTextAreaElement | null;
    const startEl = document.getElementById('input-quick-key-start') as HTMLInputElement | null;
    if (!txtEl || !txtEl.value.trim()) {
      themeManager.showToast('Vui lòng nhập chuỗi đáp án (VD: 1A 2BD 3C 4AEF)');
      return;
    }

    const startNum = parseInt(startEl?.value || '1', 10) || 1;
    const keyMap = parseQuickAnswerKey(txtEl.value, startNum);
    const mappedKeys = Object.keys(keyMap);

    if (mappedKeys.length === 0) {
      themeManager.showToast('Không nhận diện được chuỗi đáp án hợp lệ (A–F).');
      return;
    }

    let appliedCount = 0;
    mappedKeys.forEach((qNumStr) => {
      const qNum = parseInt(qNumStr, 10);
      const qIdx = qNum - 1;
      const indices = keyMap[qNum];
      const q = this.currentQuestions[qIdx];
      if (q && indices && indices.length > 0) {
        const valid = indices.filter((i) => i < Math.max(2, q.options.length));
        if (valid.length > 0) {
          q.correctAnswer = valid;
          if (valid.length > 1) {
            q.type = 'multiple';
            q.expectedAnswerCount = valid.length;
          }
          appliedCount++;
        }
      }
    });

    this.closeQuickKeyModal();
    this.renderAnswerMatrix();
    this.updateHeaderStats();
    if (this.countUnanswered() === 0) this.hideReviewBanner();
    themeManager.showToast(`✓ Đã cập nhật đáp án cho ${appliedCount} câu hỏi!`);
  }

  private updateSourceView(): void {
    const area = document.getElementById('studio-source-textarea') as HTMLTextAreaElement | null;
    if (area) {
      area.value = this.rawSourceText || this.questionsToTxt(this.currentQuestions);
    }
  }

  public questionsToTxt(questions: Question[]): string {
    return questions
      .map((q, idx) => {
        const opts = (q.options || [])
          .map((opt, oIdx) => `${String.fromCharCode(65 + oIdx)}. ${opt}`)
          .join('\n');
        const correctLetters = (q.correctAnswer || [])
          .map((a) => String.fromCharCode(65 + a))
          .join(', ');
        const exp = q.explanation ? `\nExplanation: ${q.explanation}` : '';
        return `Question ${idx + 1}: ${q.text}\n${opts}\nAnswer: ${correctLetters}${exp}`;
      })
      .join('\n\n');
  }

  public createBlankQuestion(number = 1): Question {
    return {
      id: `q_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      index: number,
      text: `Nhập nội dung câu hỏi số ${number}...`,
      options: ['Phương án A', 'Phương án B', 'Phương án C', 'Phương án D'],
      type: 'single',
      correctAnswer: [],
      explanation: '',
    };
  }

  private renderQuestionList(filterKeyword = ''): void {
    const listContainer = document.getElementById('studio-qlist');
    if (!listContainer) return;

    listContainer.innerHTML = '';
    const keyword = filterKeyword.trim().toLowerCase();

    this.currentQuestions.forEach((q, idx) => {
      if (keyword && !(q.text || '').toLowerCase().includes(keyword)) return;

      const item = document.createElement('div');
      item.className = 'studio-q-item' + (idx === this.activeQuestionIndex ? ' active' : '');
      const hasWarning = !q.correctAnswer || q.correctAnswer.length === 0;
      const badgeType = q.type === 'multiple' ? 'Nhiều ĐA' : '1 ĐA';

      item.innerHTML = `
        <div class="studio-q-item-header">
          <span class="studio-q-num">Câu ${idx + 1}</span>
          <span class="studio-q-badge">${badgeType}</span>
        </div>
        <div class="studio-q-snippet">${escapeHtml(this.stripMathTags(q.text || '')).slice(0, 68) || '(Trống)'}</div>
        <div class="studio-q-meta">
          <span>${q.options?.length || 0} lựa chọn</span>
          ${hasWarning ? '<span class="studio-q-warn">⚠ Thiếu ĐA</span>' : '<span>✓ OK</span>'}
        </div>
      `;

      item.addEventListener('click', () => {
        this.saveCurrentQuestionFromForm();
        this.activeQuestionIndex = idx;
        this.renderQuestionList(filterKeyword);
        this.loadQuestionDetail(this.activeQuestionIndex);
      });

      listContainer.appendChild(item);
    });
  }

  private loadQuestionDetail(idx: number): void {
    const q = this.currentQuestions[idx];
    if (!q) return;

    const qTitleInput = document.getElementById('studio-input-q') as HTMLTextAreaElement | null;
    const qTypeSelect = document.getElementById('studio-select-type') as HTMLSelectElement | null;
    const qExpInput = document.getElementById('studio-input-exp') as HTMLTextAreaElement | null;
    const curIndexLabel = document.getElementById('studio-current-q-index');

    if (curIndexLabel) curIndexLabel.textContent = `Câu ${idx + 1} / ${this.currentQuestions.length}`;
    if (qTitleInput) qTitleInput.value = q.text || '';
    if (qTypeSelect) qTypeSelect.value = q.type || 'single';
    if (qExpInput) qExpInput.value = q.explanation || '';

    this.renderOptionsForm(q);
    this.updateLivePreview(q);
  }

  private renderOptionsForm(q: Question): void {
    const container = document.getElementById('studio-options-container');
    if (!container) return;
    container.innerHTML = '';

    const answers = q.correctAnswer || [];
    q.options.forEach((optText, optIdx) => {
      const letter = String.fromCharCode(65 + optIdx);
      const isCorrect = answers.includes(optIdx);

      const row = document.createElement('div');
      row.className = 'studio-opt-row';
      row.innerHTML = `
        <button type="button" class="btn-action matrix-opt-pill ${isCorrect ? 'active' : ''}" title="Đánh dấu đáp án đúng">${letter}</button>
        <input type="text" class="custom-select studio-opt-input" value="${escapeHtml(optText)}">
        <button type="button" class="btn-action btn-del-opt" title="Xóa phương án">✕</button>
      `;

      row.querySelector('.matrix-opt-pill')?.addEventListener('click', () => {
        if (!Array.isArray(q.correctAnswer)) q.correctAnswer = [];
        if (q.type === 'multiple') {
          const exIdx = q.correctAnswer.indexOf(optIdx);
          if (exIdx > -1) q.correctAnswer.splice(exIdx, 1);
          else q.correctAnswer = [...q.correctAnswer, optIdx].sort((a, b) => a - b);
          q.expectedAnswerCount = q.correctAnswer.length > 1 ? q.correctAnswer.length : undefined;
        } else {
          q.correctAnswer = [optIdx];
        }
        this.renderOptionsForm(q);
        this.updateLivePreview(q);
        this.updateHeaderStats();
      });

      const inputEl = row.querySelector('.studio-opt-input') as HTMLInputElement | null;
      inputEl?.addEventListener('input', () => {
        q.options[optIdx] = inputEl.value;
        this.updateLivePreview(q);
      });

      row.querySelector('.btn-del-opt')?.addEventListener('click', () => {
        if (q.options.length <= 2) {
          themeManager.showToast('Mỗi câu cần tối thiểu 2 lựa chọn (A–B).');
          return;
        }
        q.options.splice(optIdx, 1);
        q.correctAnswer = q.correctAnswer
          .filter((a) => a !== optIdx)
          .map((a) => (a > optIdx ? a - 1 : a));
        this.renderOptionsForm(q);
        this.updateLivePreview(q);
      });

      container.appendChild(row);
    });
  }

  private updateLivePreview(q: Question): void {
    const previewBox = document.getElementById('studio-preview-box');
    if (!previewBox) return;

    const renderedQ = KaTeXRenderer.renderTextWithMath(
      CodeRenderer.parseMarkdownCodeBlocks(q.text || '')
    );
    const answers = q.correctAnswer || [];
    const optionsHtml = (q.options || [])
      .map((opt, optIdx) => {
        const letter = String.fromCharCode(65 + optIdx);
        const isCorr = answers.includes(optIdx);
        return `
          <div class="studio-preview-opt ${isCorr ? 'is-correct' : ''}">
            <strong>${letter}.</strong>
            <span>${KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(opt))}</span>
            ${isCorr ? '<span>✓</span>' : ''}
          </div>
        `;
      })
      .join('');

    const expHtml = q.explanation
      ? `<div class="studio-preview-exp"><strong>Giải thích:</strong> ${KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(q.explanation))}</div>`
      : '';

    previewBox.innerHTML = sanitizeHtml(
      `<div class="studio-preview-q">${renderedQ}</div><div>${optionsHtml}</div>${expHtml}`
    );
  }

  private saveCurrentQuestionFromForm(): void {
    const q = this.currentQuestions[this.activeQuestionIndex];
    if (!q) return;

    const qTitleInput = document.getElementById('studio-input-q') as HTMLTextAreaElement | null;
    const qTypeSelect = document.getElementById('studio-select-type') as HTMLSelectElement | null;
    const qExpInput = document.getElementById('studio-input-exp') as HTMLTextAreaElement | null;

    if (qTitleInput) q.text = qTitleInput.value;
    if (qTypeSelect) q.type = (qTypeSelect.value || 'single') as QuestionType;
    if (qExpInput) q.explanation = qExpInput.value;
  }

  public async applyAndStartExam(): Promise<void> {
    this.saveCurrentQuestionFromForm();
    if (!this.currentExam) return;
    if (this.currentQuestions.length === 0) {
      themeManager.showToast('Đề thi cần có ít nhất 1 câu hỏi.');
      return;
    }

    const titleInp = document.getElementById('studio-exam-title-input') as HTMLInputElement | null;
    const codeInp = document.getElementById('studio-course-code-input') as HTMLInputElement | null;

    if (titleInp && titleInp.value.trim()) {
      this.currentExam.title = titleInp.value.trim();
    }
    const courseCode =
      codeInp?.value.trim().toUpperCase() ||
      detectFptCourseCode(this.currentExam.title) ||
      this.currentExam.subject ||
      'FE';
    this.currentExam.courseCode = courseCode;
    this.currentExam.subject = courseCode;
    this.currentExam.questions = this.currentQuestions.map((q, idx) => ({ ...q, index: idx + 1 }));
    this.currentExam.totalQuestions = this.currentExam.questions.length;
    this.currentExam.updatedAt = new Date().toISOString();

    try {
      await localDB.saveExam(this.currentExam);
      themeManager.showToast('💾 Đã lưu bộ đề vào thư viện máy!');
    } catch (err) {
      console.warn('[Studio Save Exam Warning]', err);
      themeManager.showToast('Không thể lưu bộ đề vào IndexedDB lúc này.');
    }
    this.close();
    this.onApplyCallback?.(this.currentExam);
  }

  private bindStaticListeners(): void {
    document.getElementById('tab-btn-matrix')?.addEventListener('click', () => this.switchView('matrix'));
    document.getElementById('tab-btn-detail')?.addEventListener('click', () => this.switchView('detail'));
    document.getElementById('tab-btn-source')?.addEventListener('click', () => this.switchView('source'));
    document.getElementById('btn-close-studio')?.addEventListener('click', () => this.close());
    document.getElementById('btn-studio-apply')?.addEventListener('click', () => void this.applyAndStartExam());

    const openQuick = () => this.openQuickKeyModal();
    document.getElementById('btn-studio-quick-key')?.addEventListener('click', openQuick);
    document.getElementById('btn-matrix-quick-key')?.addEventListener('click', openQuick);
    document.getElementById('btn-banner-quick-key')?.addEventListener('click', openQuick);

    document.getElementById('btn-close-quick-key')?.addEventListener('click', () => this.closeQuickKeyModal());
    document.getElementById('btn-cancel-quick-key')?.addEventListener('click', () => this.closeQuickKeyModal());
    document.getElementById('btn-apply-quick-key')?.addEventListener('click', () => this.applyQuickKeyString());

    document.getElementById('studio-filter-all')?.addEventListener('click', (e) => {
      this.setFilterActive(e.currentTarget as HTMLElement);
      this.renderAnswerMatrix('all');
    });
    document.getElementById('studio-filter-unanswered')?.addEventListener('click', (e) => {
      this.setFilterActive(e.currentTarget as HTMLElement);
      this.renderAnswerMatrix('unanswered');
    });
    document.getElementById('studio-filter-answered')?.addEventListener('click', (e) => {
      this.setFilterActive(e.currentTarget as HTMLElement);
      this.renderAnswerMatrix('answered');
    });

    const searchInp = document.getElementById('studio-search-input') as HTMLInputElement | null;
    searchInp?.addEventListener('input', () => {
      this.renderAnswerMatrix(this.currentMatrixFilter, searchInp.value);
    });

    document.getElementById('btn-copy-source-text')?.addEventListener('click', () => {
      const area = document.getElementById('studio-source-textarea') as HTMLTextAreaElement | null;
      if (area?.value) {
        void navigator.clipboard?.writeText(area.value).catch(() => {});
        themeManager.showToast('✓ Đã sao chép nội dung đề!');
      }
    });

    const qTitleInput = document.getElementById('studio-input-q') as HTMLTextAreaElement | null;
    qTitleInput?.addEventListener('input', () => {
      const q = this.currentQuestions[this.activeQuestionIndex];
      if (q) {
        q.text = qTitleInput.value;
        this.updateLivePreview(q);
      }
    });

    const qExpInput = document.getElementById('studio-input-exp') as HTMLTextAreaElement | null;
    qExpInput?.addEventListener('input', () => {
      const q = this.currentQuestions[this.activeQuestionIndex];
      if (q) {
        q.explanation = qExpInput.value;
        this.updateLivePreview(q);
      }
    });

    const qTypeSelect = document.getElementById('studio-select-type') as HTMLSelectElement | null;
    qTypeSelect?.addEventListener('change', () => {
      const q = this.currentQuestions[this.activeQuestionIndex];
      if (q) {
        q.type = (qTypeSelect.value || 'single') as QuestionType;
        this.renderOptionsForm(q);
        this.updateLivePreview(q);
        this.updateHeaderStats();
      }
    });

    document.getElementById('btn-studio-add-opt')?.addEventListener('click', () => {
      const q = this.currentQuestions[this.activeQuestionIndex];
      if (q) {
        if (q.options.length >= 6) {
          themeManager.showToast('Tối đa 6 lựa chọn (A–F) cho mỗi câu hỏi FE.');
          return;
        }
        const nextLetter = String.fromCharCode(65 + q.options.length);
        q.options.push(`Phương án ${nextLetter}`);
        this.renderOptionsForm(q);
        this.updateLivePreview(q);
      }
    });

    document.getElementById('btn-studio-add-q')?.addEventListener('click', () => {
      this.saveCurrentQuestionFromForm();
      const blank = this.createBlankQuestion(this.currentQuestions.length + 1);
      this.currentQuestions.push(blank);
      this.activeQuestionIndex = this.currentQuestions.length - 1;
      this.renderQuestionList();
      this.loadQuestionDetail(this.activeQuestionIndex);
      this.updateHeaderStats();
    });

    document.getElementById('btn-studio-del-q')?.addEventListener('click', () => {
      if (this.currentQuestions.length <= 1) {
        themeManager.showToast('Đề thi cần có ít nhất 1 câu hỏi.');
        return;
      }
      this.currentQuestions.splice(this.activeQuestionIndex, 1);
      if (this.activeQuestionIndex >= this.currentQuestions.length) {
        this.activeQuestionIndex = this.currentQuestions.length - 1;
      }
      this.renderQuestionList();
      this.loadQuestionDetail(this.activeQuestionIndex);
      this.updateHeaderStats();
    });

    document.getElementById('btn-studio-export-json')?.addEventListener('click', () => {
      this.saveCurrentQuestionFromForm();
      if (!this.currentExam) return;
      this.currentExam.questions = this.currentQuestions;
      this.currentExam.totalQuestions = this.currentQuestions.length;
      const blob = new Blob([JSON.stringify(this.currentExam, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      try {
        const dl = document.createElement('a');
        dl.href = url;
        dl.download = `${(this.currentExam.title || 'exam').replace(/\s+/g, '_')}.json`;
        document.body.appendChild(dl);
        dl.click();
        document.body.removeChild(dl);
      } finally {
        URL.revokeObjectURL(url);
      }
    });

    document.getElementById('btn-studio-export-txt')?.addEventListener('click', () => {
      this.saveCurrentQuestionFromForm();
      const txt = this.questionsToTxt(this.currentQuestions);
      const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const dl = document.createElement('a');
        dl.href = url;
        dl.download = `${(this.currentExam?.title || 'exam').replace(/\s+/g, '_')}.txt`;
        document.body.appendChild(dl);
        dl.click();
        document.body.removeChild(dl);
      } finally {
        URL.revokeObjectURL(url);
      }
    });
  }

  private setFilterActive(targetBtn: HTMLElement): void {
    document.querySelectorAll('.studio-filter-btn').forEach((b) => b.classList.remove('active'));
    targetBtn.classList.add('active');
  }

  private stripMathTags(str: string): string {
    return str
      .replace(/\$\$(.*?)\$\$/g, ' $1 ')
      .replace(/\$(.*?)\$/g, '$1')
      .replace(/```[\s\S]*?```/g, '[Code]')
      .replace(/\s+/g, ' ')
      .trim();
  }
}

export const questionStudio = new QuestionStudio();
