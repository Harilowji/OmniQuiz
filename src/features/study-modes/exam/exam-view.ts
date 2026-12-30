/**
 * src/features/study-modes/exam/exam-view.ts
 * FPT University EOS Client Exam View:
 * - Default 1 question / screen (EOS Layout) with 1-click toggle to All-Questions List view
 * - Clean Topbar: Exam title, font size A- / A+, answered X/N counter, Flag button, Finish button
 * - Supports 2–6 options (A–F), multi-select checkboxes with expectedAnswerCount guidance & warning
 * - Full Review Mode with filter tabs: Tất cả | Câu sai | Câu đúng | Đã cắm cờ
 */

import type { Exam, Question, ExamAttempt } from '../../../shared/types';
import { examStateMachine } from '../../exam-engine/exam-state-machine';
import { questionNavigator } from '../../exam-engine/question-navigator';
import { themeManager } from '../../theme/theme-manager';
import { isQuestionAnswered, isQuestionCorrect } from '../../analytics/analytics-service';
import { KaTeXRenderer } from '../../../shared/renderers/katex';
import { CodeRenderer } from '../../../shared/renderers/code';
import { escapeHtml, sanitizeHtml, sanitizeSafeUrl } from '../../../shared/security/sanitizer';

export type ExamLayoutMode = 'single' | 'list';
export type ReviewFilterTab = 'all' | 'wrong' | 'correct' | 'flagged';

export class ExamView {
  private exam: Exam | null = null;
  private container: HTMLElement | null = null;
  private isReviewMode: boolean = false;
  private layoutMode: ExamLayoutMode = 'single';
  private reviewFilter: ReviewFilterTab = 'all';
  private reviewAttempt: ExamAttempt | null = null;
  private activeQuestionIndex: number = 0;
  private unbindTouchSwipe: (() => void) | null = null;
  private onQuestionChangeCb: ((idx: number) => void) | null = null;

  public isReview(): boolean {
    return this.isReviewMode;
  }

  public getLayoutMode(): ExamLayoutMode {
    return this.layoutMode;
  }

  public getActiveQuestionIndex(): number {
    return this.activeQuestionIndex;
  }

  public setLayoutMode(mode: ExamLayoutMode): void {
    this.layoutMode = mode;
    if (this.isReviewMode && this.reviewAttempt) {
      this.renderReviewDom(this.reviewAttempt);
    } else {
      this.render();
    }
  }

  public init(
    exam: Exam,
    containerId: string = 'exam-container',
    options?: { layoutMode?: ExamLayoutMode; onQuestionChange?: (idx: number) => void }
  ): void {
    this.exam = exam;
    this.container = document.getElementById(containerId);
    this.isReviewMode = false;
    this.reviewAttempt = null;
    this.reviewFilter = 'all';
    this.layoutMode = options?.layoutMode ?? 'single';
    this.activeQuestionIndex = 0;
    this.onQuestionChangeCb = options?.onQuestionChange ?? null;

    questionNavigator.init(exam.questions.length, {
      onQuestionSelect: (idx) => this.goToQuestion(idx),
      onOptionToggle: (qIdx, optIdx) => {
        if (this.isReviewMode) return;
        examStateMachine.selectAnswer(qIdx, optIdx);
        this.updateQuestionDom(qIdx);
      },
      onFlagToggle: (qIdx) => {
        if (this.isReviewMode) return;
        examStateMachine.toggleFlag(qIdx);
        this.updateQuestionDom(qIdx);
      },
    });

    this.render();
  }

  public goToQuestion(idx: number): void {
    if (!this.exam) return;
    if (idx < 0 || idx >= this.exam.questions.length) return;
    this.activeQuestionIndex = idx;

    if (!this.isReviewMode && this.layoutMode === 'single') {
      this.render();
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      this.highlightActiveQuestion(idx);
    }
    this.onQuestionChangeCb?.(idx);
  }

  public renderReviewMode(
    attempt: ExamAttempt,
    containerId: string = 'exam-container',
    filter: ReviewFilterTab = 'all'
  ): void {
    if (!this.exam) return;
    this.container = document.getElementById(containerId);
    this.isReviewMode = true;
    this.reviewAttempt = attempt;
    this.reviewFilter = filter;
    this.layoutMode = 'list';

    questionNavigator.init(this.exam.questions.length, {
      onQuestionSelect: (idx) => this.highlightActiveQuestion(idx),
      onOptionToggle: () => {},
      onFlagToggle: () => {},
    });

    this.renderReviewDom(attempt);
  }

  private renderQuestionStem(q: Question): string {
    const hasMarkdownCode = /```[\s\S]*?```/.test(q.text);
    const baseText = KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(q.text));
    const extraCode =
      !hasMarkdownCode && q.codeSnippet?.code
        ? CodeRenderer.renderCodeBlock(q.codeSnippet.code, q.codeSnippet.language || 'c')
        : '';
    const safeImg = sanitizeSafeUrl(q.mediaUrl || q.imageUrl || '');
    const imgHtml = safeImg
      ? `<div class="q-image-wrap"><img src="${escapeHtml(safeImg)}" alt="Minh họa câu hỏi" class="q-diagram-img" loading="lazy" /></div>`
      : '';
    return `${baseText}${extraCode}${imgHtml}`;
  }

  private isMultiSelectQuestion(q: Question): boolean {
    return q.type === 'multiple' || (q.expectedAnswerCount ?? 1) > 1 || q.correctAnswer.length > 1;
  }

  private getExpectedCount(q: Question): number | undefined {
    if (q.expectedAnswerCount && q.expectedAnswerCount > 1) return q.expectedAnswerCount;
    if (q.correctAnswer.length > 1) return q.correctAnswer.length;
    return undefined;
  }

  private renderEosTopbar(): string {
    if (!this.exam) return '';
    const attempt = examStateMachine.getAttempt();
    const answers = attempt?.answers || {};
    const totalCount = this.exam.questions.length;
    const answeredCount = Object.values(answers).filter((arr) => Array.isArray(arr) && arr.length > 0).length;
    const flagged = attempt?.flaggedQuestions || [];
    const currentFlagged = flagged.includes(this.activeQuestionIndex);

    return `
      <div class="eos-topbar" role="region" aria-label="Thanh điều khiển phòng thi EOS">
        <div class="eos-topbar-left">
          <span class="eos-mode-badge">EOS MODE</span>
          <span class="eos-exam-title" title="${escapeHtml(this.exam.title)}">${escapeHtml(this.exam.title)}</span>
        </div>
        <div class="eos-topbar-controls">
          <div class="eos-font-group" role="group" aria-label="Điều chỉnh cỡ chữ">
            <button type="button" class="btn-eos-tool" id="btn-eos-font-dec" title="Giảm cỡ chữ">A-</button>
            <span class="eos-font-scale-val">${themeManager.getFontScale()}%</span>
            <button type="button" class="btn-eos-tool" id="btn-eos-font-inc" title="Tăng cỡ chữ">A+</button>
          </div>
          <button type="button" class="btn-eos-tool" id="btn-eos-toggle-layout" title="Chuyển chế độ 1 câu / Danh sách">
            ${this.layoutMode === 'single' ? '☰ Danh sách' : '▣ 1 câu/màn hình'}
          </button>
          <span class="eos-progress-pill" id="eos-topbar-progress">Đã làm ${answeredCount}/${totalCount}</span>
          ${
            this.layoutMode === 'single'
              ? `<button type="button" class="btn-eos-tool btn-eos-flag ${currentFlagged ? 'active' : ''}" id="btn-eos-topbar-flag" data-q="${this.activeQuestionIndex}">
                  ${currentFlagged ? '🚩 Đã cắm cờ' : '⚑ Cắm cờ'}
                </button>`
              : ''
          }
          <button type="button" class="btn-eos-finish" id="btn-eos-topbar-finish">Finish</button>
        </div>
      </div>
    `;
  }

  private renderQuestionCard(q: Question, idx: number, attempt: ExamAttempt | null): string {
    const selected = attempt?.answers[idx] || [];
    const isFlagged = attempt?.flaggedQuestions.includes(idx) || false;
    const isMulti = this.isMultiSelectQuestion(q);
    const expectedCount = this.getExpectedCount(q);

    const typeBadge = isMulti
      ? expectedCount
        ? `Chọn ${expectedCount} đáp án`
        : 'Chọn nhiều đáp án'
      : 'Chọn 1 đáp án';

    let selectionHintHtml = '';
    if (isMulti && selected.length > 0 && expectedCount) {
      if (selected.length < expectedCount) {
        selectionHintHtml = `<div class="eos-multi-warn" role="status">⚠ Bạn mới chọn ${selected.length}/${expectedCount} đáp án.</div>`;
      } else if (selected.length > expectedCount) {
        selectionHintHtml = `<div class="eos-multi-warn" role="status">⚠ Bạn đã chọn dư (${selected.length}/${expectedCount} đáp án).</div>`;
      } else {
        selectionHintHtml = `<div class="eos-multi-ok" role="status">✓ Đã chọn đủ ${expectedCount}/${expectedCount} đáp án.</div>`;
      }
    }

    let bodyInputHtml = '';
    if (q.type === 'short_answer') {
      const curText = attempt?.shortAnswers?.[idx] || '';
      bodyInputHtml = `
        <div class="short-answer-input-wrap">
          <label for="short-ans-${idx}" class="short-answer-hint">Nhập câu trả lời:</label>
          <input type="text" id="short-ans-${idx}" class="short-answer-input" data-q="${idx}" value="${escapeHtml(curText)}" placeholder="Nhập đáp án..." autocomplete="off" />
        </div>
      `;
    } else {
      const optionsHtml = q.options
        .map((optText: string, optIdx: number) => {
          const isSel = selected.includes(optIdx);
          const optLetter = String.fromCharCode(65 + optIdx);
          const optContent = KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(optText));

          return `
            <div class="option ${isSel ? 'selected' : ''} ${isMulti ? 'option-multi' : ''}" tabindex="0" role="${isMulti ? 'checkbox' : 'radio'}" aria-checked="${isSel}" data-q="${idx}" data-opt="${optIdx}">
              <div class="option-indicator ${isMulti ? 'indicator-checkbox' : ''}">${isMulti ? (isSel ? '✓' : optLetter) : optLetter}</div>
              <div class="option-letter-prefix">${isMulti ? `${optLetter}.` : ''}</div>
              <div class="option-content">${optContent}</div>
            </div>
          `;
        })
        .join('');
      bodyInputHtml = `<div class="options-container">${optionsHtml}</div>${selectionHintHtml}`;
    }

    const passageHtml = q.passage
      ? `
        <div class="sat-passage-pane">
          <div class="passage-header">Tài liệu / Đoạn văn tham khảo</div>
          <div class="passage-content">${KaTeXRenderer.renderTextWithMath(q.passage)}</div>
        </div>
      `
      : '';

    const total = this.exam?.questions.length ?? 0;
    const singleNavFooter =
      this.layoutMode === 'single'
        ? `
          <div class="eos-nav-footer">
            <button type="button" class="btn-q-nav" id="btn-eos-prev" ${idx === 0 ? 'disabled' : ''}>← Câu trước</button>
            <span class="q-indicator-pill">Câu ${idx + 1} / ${total}</span>
            <button type="button" class="btn-q-nav btn-next-main" id="btn-eos-next" ${idx >= total - 1 ? 'disabled' : ''}>Câu tiếp →</button>
          </div>
        `
        : '';

    return `
      <div class="question-block cbt-exam-card ${idx === this.activeQuestionIndex ? 'active-focus' : ''}" id="q-card-${idx}">
        ${passageHtml}
        <div class="q-header">
          <div class="q-header-left">
            <span class="question-title">Câu ${idx + 1}</span>
            <span class="q-badge-type ${isMulti ? 'badge-multi' : ''}">${typeBadge}</span>
          </div>
          <button type="button" class="flag-btn ${isFlagged ? 'active' : ''}" data-q="${idx}" aria-pressed="${isFlagged}">
            <span>${isFlagged ? '🚩 Đã cắm cờ' : '⚑ Cắm cờ'}</span>
          </button>
        </div>
        <div class="q-text">${this.renderQuestionStem(q)}</div>
        ${bodyInputHtml}
        ${singleNavFooter}
      </div>
    `;
  }

  public render(): void {
    if (!this.container || !this.exam) return;

    const attempt = examStateMachine.getAttempt();
    const topbarHtml = this.renderEosTopbar();

    let questionsHtml = '';
    if (this.layoutMode === 'single') {
      const q = this.exam.questions[this.activeQuestionIndex];
      if (q) {
        questionsHtml = this.renderQuestionCard(q, this.activeQuestionIndex, attempt);
      }
    } else {
      questionsHtml = this.exam.questions
        .map((q, idx) => this.renderQuestionCard(q, idx, attempt))
        .join('');
    }

    this.container.innerHTML = sanitizeHtml(topbarHtml + questionsHtml);
    this.bindEvents();
    this.highlightActiveQuestion(this.activeQuestionIndex);
  }

  private renderReviewDom(attempt: ExamAttempt): void {
    if (!this.container || !this.exam) return;

    const answers = attempt.answers || {};
    const shortAnswers = attempt.shortAnswers || {};
    const flagged = attempt.flaggedQuestions || [];

    const total = this.exam.questions.length;
    let correctCount = 0;
    let wrongCount = 0;

    const items = this.exam.questions.map((q, idx) => {
      const selected = answers[idx] || [];
      const shortVal = shortAnswers[idx];
      const answered = isQuestionAnswered(q, selected, shortVal);
      const correct = isQuestionCorrect(q, selected, shortVal);
      const isFlagged = flagged.includes(idx);
      if (correct) correctCount++;
      else wrongCount++;
      return { q, idx, selected, shortVal, answered, correct, isFlagged };
    });

    const filtered = items.filter((it) => {
      if (this.reviewFilter === 'wrong') return !it.correct;
      if (this.reviewFilter === 'correct') return it.correct;
      if (this.reviewFilter === 'flagged') return it.isFlagged;
      return true;
    });

    const reviewBarHtml = `
      <div class="eos-review-bar" role="tablist" aria-label="Lọc câu hỏi khi xem lại">
        <button type="button" role="tab" class="review-tab-btn ${this.reviewFilter === 'all' ? 'active' : ''}" data-review-tab="all">Tất cả (${total})</button>
        <button type="button" role="tab" class="review-tab-btn ${this.reviewFilter === 'wrong' ? 'active' : ''}" data-review-tab="wrong">Câu sai (${wrongCount})</button>
        <button type="button" role="tab" class="review-tab-btn ${this.reviewFilter === 'correct' ? 'active' : ''}" data-review-tab="correct">Câu đúng (${correctCount})</button>
        <button type="button" role="tab" class="review-tab-btn ${this.reviewFilter === 'flagged' ? 'active' : ''}" data-review-tab="flagged">Đã cắm cờ (${flagged.length})</button>
      </div>
    `;

    const cardsHtml =
      filtered.length === 0
        ? `<div class="empty-filter-state">Không có câu hỏi nào trong mục này.</div>`
        : filtered
            .map(({ q, idx, selected, shortVal, answered, correct, isFlagged }) => {
              const correctAnswers = q.correctAnswer || [];
              const correctSummary =
                q.type === 'short_answer'
                  ? q.shortAnswerKey || ''
                  : correctAnswers.map((a) => String.fromCharCode(65 + a)).join(', ');

              let optionsHtml = '';
              if (q.type === 'short_answer') {
                optionsHtml = `
                  <div class="option ${!answered ? '' : correct ? 'correct' : 'incorrect'}">
                    <div class="option-content">
                      <strong>Trả lời:</strong> ${escapeHtml(shortVal || '(Chưa nhập)')}
                      <span class="opt-status-tag correct-tag">Đáp án: ${escapeHtml(q.shortAnswerKey || '--')}</span>
                    </div>
                  </div>
                `;
              } else {
                optionsHtml = q.options
                  .map((optText, optIdx) => {
                    const isSel = selected.includes(optIdx);
                    const isCorr = correctAnswers.includes(optIdx);
                    const optLetter = String.fromCharCode(65 + optIdx);
                    const optContent = KaTeXRenderer.renderTextWithMath(
                      CodeRenderer.parseMarkdownCodeBlocks(optText)
                    );
                    let cls = 'option';
                    if (isCorr) cls += ' correct';
                    else if (isSel && !isCorr) cls += ' incorrect';

                    return `
                      <div class="${cls}" data-q="${idx}" data-opt="${optIdx}">
                        <div class="option-indicator">${optLetter}</div>
                        <div class="option-content">${optContent}</div>
                        ${isCorr ? '<span class="opt-status-tag correct-tag">✓ Đáp án đúng</span>' : ''}
                        ${isSel && !isCorr ? '<span class="opt-status-tag wrong-tag">✗ Đã chọn sai</span>' : ''}
                      </div>
                    `;
                  })
                  .join('');
              }

              const statusBadge = correct
                ? `<span class="badge-q-status badge-q-correct">✓ ĐÚNG</span>`
                : !answered
                  ? `<span class="badge-q-status badge-q-unattempted">CHƯA LÀM (ĐA: ${escapeHtml(correctSummary)})</span>`
                  : `<span class="badge-q-status badge-q-incorrect">✗ SAI (ĐA: ${escapeHtml(correctSummary)})</span>`;

              const expHtml = q.explanation
                ? `<div class="explanation show" style="display: block;">
                    <div class="exp-header"><strong>💡 Giải thích:</strong></div>
                    <div class="exp-body">${KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(q.explanation))}</div>
                  </div>`
                : '';

              return `
                <div class="question-block cbt-exam-card review-mode-card" id="q-card-${idx}">
                  <div class="q-header">
                    <div class="q-header-left">
                      <span class="question-title">Câu ${idx + 1}</span>
                      ${statusBadge}
                    </div>
                    <div class="review-flag-tag">${isFlagged ? '🚩 Đã cắm cờ' : ''}</div>
                  </div>
                  <div class="q-text">${this.renderQuestionStem(q)}</div>
                  <div class="options-container">${optionsHtml}</div>
                  ${expHtml}
                </div>
              `;
            })
            .join('');

    this.container.innerHTML = sanitizeHtml(reviewBarHtml + cardsHtml);
    this.bindCodeCopyButtons();

    this.container.querySelectorAll<HTMLButtonElement>('[data-review-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = (btn.getAttribute('data-review-tab') || 'all') as ReviewFilterTab;
        this.reviewFilter = next;
        this.renderReviewDom(attempt);
      });
    });
  }

  private bindEvents(): void {
    if (!this.container) return;

    this.unbindTouchSwipe?.();
    this.unbindTouchSwipe = questionNavigator.bindTouchSwipe(this.container);
    this.bindCodeCopyButtons();

    this.container.querySelector('#btn-eos-font-dec')?.addEventListener('click', () => {
      themeManager.adjustFontScale(-1);
    });
    this.container.querySelector('#btn-eos-font-inc')?.addEventListener('click', () => {
      themeManager.adjustFontScale(1);
    });
    this.container.querySelector('#btn-eos-toggle-layout')?.addEventListener('click', () => {
      this.setLayoutMode(this.layoutMode === 'single' ? 'list' : 'single');
    });

    this.container.querySelector('#btn-eos-topbar-finish')?.addEventListener('click', () => {
      const finishBtn =
        (document.getElementById('finish-btn') as HTMLButtonElement | null) ||
        (document.getElementById('txt-btn-submit-aside') as HTMLButtonElement | null);
      if (finishBtn) finishBtn.click();
      else void examStateMachine.submit();
    });

    this.container.querySelector('#btn-eos-topbar-flag')?.addEventListener('click', () => {
      examStateMachine.toggleFlag(this.activeQuestionIndex);
      this.render();
    });

    this.container.querySelector('#btn-eos-prev')?.addEventListener('click', () => {
      questionNavigator.prevQuestion();
    });
    this.container.querySelector('#btn-eos-next')?.addEventListener('click', () => {
      questionNavigator.nextQuestion();
    });

    this.container.querySelectorAll('.option').forEach((el) => {
      const handleSelect = () => {
        const qIdx = parseInt(el.getAttribute('data-q') || '0', 10);
        const optIdx = parseInt(el.getAttribute('data-opt') || '0', 10);
        examStateMachine.selectAnswer(qIdx, optIdx);
        this.updateQuestionDom(qIdx);
      };
      el.addEventListener('click', handleSelect);
      el.addEventListener('keydown', (ev) => {
        const key = (ev as KeyboardEvent).key;
        if (key === 'Enter' || key === ' ') {
          ev.preventDefault();
          handleSelect();
        }
      });
    });

    this.container.querySelectorAll<HTMLInputElement>('.short-answer-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const qIdx = parseInt(inp.getAttribute('data-q') || '0', 10);
        examStateMachine.setShortAnswer(qIdx, inp.value);
        this.updateQuestionDom(qIdx);
      });
    });

    this.container.querySelectorAll('.flag-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const qIdx = parseInt(btn.getAttribute('data-q') || '0', 10);
        examStateMachine.toggleFlag(qIdx);
        this.updateQuestionDom(qIdx);
      });
    });
  }

  private bindCodeCopyButtons(): void {
    this.container?.querySelectorAll<HTMLButtonElement>('.btn-copy-code').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute('data-code') || '';
        const code = decodeURIComponent(raw);
        void navigator.clipboard?.writeText(code);
        const label = btn.querySelector('.copy-label');
        if (label) {
          label.textContent = 'Đã chép';
          setTimeout(() => {
            label.textContent = 'Sao chép';
          }, 1500);
        }
      });
    });
  }

  private updateQuestionDom(qIdx: number): void {
    if (this.layoutMode === 'single' && qIdx === this.activeQuestionIndex) {
      this.render();
      return;
    }

    const card = document.getElementById(`q-card-${qIdx}`);
    const attempt = examStateMachine.getAttempt();
    const selected = attempt?.answers[qIdx] || [];
    const isFlagged = attempt?.flaggedQuestions.includes(qIdx) || false;

    if (card) {
      card.querySelectorAll('.option').forEach((optEl) => {
        const optIdx = parseInt(optEl.getAttribute('data-opt') || '-1', 10);
        const isSel = selected.includes(optIdx);
        optEl.classList.toggle('selected', isSel);
        optEl.setAttribute('aria-checked', String(isSel));
      });

      const flagBtn = card.querySelector('.flag-btn');
      if (flagBtn) {
        flagBtn.classList.toggle('active', isFlagged);
        flagBtn.setAttribute('aria-pressed', String(isFlagged));
        const span = flagBtn.querySelector('span');
        if (span) span.textContent = isFlagged ? '🚩 Đã cắm cờ' : '⚑ Cắm cờ';
      }
    }

    const progressEl = document.getElementById('eos-topbar-progress');
    if (progressEl && this.exam && attempt) {
      const answeredCount = Object.values(attempt.answers).filter(
        (arr) => Array.isArray(arr) && arr.length > 0
      ).length;
      progressEl.textContent = `Đã làm ${answeredCount}/${this.exam.questions.length}`;
    }
  }

  private highlightActiveQuestion(index: number): void {
    document.querySelectorAll('.question-block').forEach((el) => el.classList.remove('active-focus'));
    document.getElementById(`q-card-${index}`)?.classList.add('active-focus');

    document.querySelectorAll('.palette-btn').forEach((b) => b.classList.remove('active-current'));
    document.getElementById(`palette-btn-${index}`)?.classList.add('active-current');
  }
}

export const examView = new ExamView();
