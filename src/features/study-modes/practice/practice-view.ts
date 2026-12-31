/**
 * src/features/study-modes/practice/practice-view.ts
 * High-Speed FPT FE Practice ("Cày Source") Mode:
 * - Instant right/wrong feedback & explanation reveal
 * - Supports A–F single & multi-select (auto-checks single choice immediately; checks multi-select once expected count selected or via "Kiểm tra" button)
 * - Fast keyboard flow: 1–6 / A–F to answer, Enter / Space to jump to next question
 * - Option strikethrough elimination tool
 */

import type { Exam, Question } from '../../../shared/types';
import { examStateMachine } from '../../exam-engine/exam-state-machine';
import { questionNavigator } from '../../exam-engine/question-navigator';
import { themeManager } from '../../theme/theme-manager';
import { isQuestionCorrect } from '../../analytics/analytics-service';
import { KaTeXRenderer } from '../../../shared/renderers/katex';
import { CodeRenderer } from '../../../shared/renderers/code';
import { escapeHtml, sanitizeHtml, sanitizeSafeUrl } from '../../../shared/security/sanitizer';

export class PracticeView {
  private exam: Exam | null = null;
  private container: HTMLElement | null = null;
  private activeIndex: number = 0;
  private layoutMode: 'single' | 'list' = 'single';
  private checkedQuestions = new Set<number>();
  private unbindTouchSwipe: (() => void) | null = null;

  public destroy(): void {
    this.unbindTouchSwipe?.();
    this.unbindTouchSwipe = null;
  }

  public init(exam: Exam, containerId: string = 'practice-container'): void {
    this.exam = exam;
    this.container = document.getElementById(containerId);
    this.activeIndex = 0;
    this.layoutMode = 'single';
    this.checkedQuestions.clear();

    questionNavigator.init(exam.questions.length, {
      spaceAdvancesQuestion: true,
      onQuestionSelect: (idx) => {
        this.activeIndex = idx;
        if (this.layoutMode === 'single') {
          this.render();
          if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
        } else {
          this.highlightActiveQuestion(idx);
        }
      },
      onOptionToggle: (qIdx, optIdx) => {
        this.handleOptionSelect(qIdx, optIdx);
      },
      onFlagToggle: (qIdx) => {
        examStateMachine.toggleFlag(qIdx);
        this.render();
      },
      onEliminateToggle: (qIdx, optIdx) => {
        examStateMachine.toggleEliminateOption(qIdx, optIdx);
        this.render();
      },
      onNextShortcut: () => {
        if (this.activeIndex < (this.exam?.questions.length ?? 0) - 1) {
          questionNavigator.nextQuestion();
        }
      },
    });

    this.render();
  }

  private isMulti(q: Question): boolean {
    return q.type === 'multiple' || (q.expectedAnswerCount ?? 1) > 1 || q.correctAnswer.length > 1;
  }

  private handleOptionSelect(qIdx: number, optIdx: number): void {
    if (!this.exam) return;
    const q = this.exam.questions[qIdx];
    if (!q) return;

    examStateMachine.selectAnswer(qIdx, optIdx);
    const attempt = examStateMachine.getAttempt();
    const selected = attempt?.answers[qIdx] || [];

    if (!this.isMulti(q)) {
      this.checkedQuestions.add(qIdx);
    } else {
      const expected = q.expectedAnswerCount || q.correctAnswer.length;
      if (expected > 1 && selected.length >= expected) {
        this.checkedQuestions.add(qIdx);
      }
    }
    this.render();
  }

  private highlightActiveQuestion(index: number): void {
    document.querySelectorAll('.question-block').forEach((el) => el.classList.remove('active-focus'));
    document.getElementById(`q-card-${index}`)?.classList.add('active-focus');

    document.querySelectorAll('.palette-btn').forEach((b) => b.classList.remove('active-current'));
    document.getElementById(`palette-btn-${index}`)?.classList.add('active-current');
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

  private renderCard(q: Question, idx: number): string {
    const attempt = examStateMachine.getAttempt();
    const selected = attempt?.answers[idx] || [];
    const eliminated = attempt?.eliminatedOptions[idx] || [];
    const isFlagged = attempt?.flaggedQuestions.includes(idx) || false;
    const isMulti = this.isMulti(q);
    const expectedCount = q.expectedAnswerCount || (q.correctAnswer.length > 1 ? q.correctAnswer.length : undefined);

    const isRevealed = this.checkedQuestions.has(idx) || (!isMulti && selected.length > 0);
    const isCorrect = isRevealed && isQuestionCorrect(q, selected);

    const optionsHtml = q.options
      .map((optText: string, optIdx: number) => {
        const isSel = selected.includes(optIdx);
        const isElim = eliminated.includes(optIdx);
        const isOptCorrect = q.correctAnswer.includes(optIdx);

        let stateClass = '';
        if (isRevealed) {
          if (isOptCorrect) stateClass = 'correct';
          else if (isSel) stateClass = 'incorrect';
        } else if (isSel) {
          stateClass = 'selected';
        }
        if (isElim) stateClass += ' eliminated-strikethrough';

        const optLetter = String.fromCharCode(65 + optIdx);
        const optContent = KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(optText));

        return `
          <div class="option ${stateClass}" tabindex="0" role="button" data-q="${idx}" data-opt="${optIdx}">
            <div class="option-indicator">${optLetter}</div>
            <div class="option-content">${optContent}</div>
            <button type="button" class="btn-strikethrough" data-q="${idx}" data-opt="${optIdx}" title="Gạch loại trừ">
              ${isElim ? '↺' : '̶S̶'}
            </button>
          </div>
        `;
      })
      .join('');

    const correctLetters = q.correctAnswer.map((i) => String.fromCharCode(65 + i)).join(', ');
    const feedbackBanner = isRevealed
      ? `<div class="practice-feedback-banner ${isCorrect ? 'fb-correct' : 'fb-wrong'}">
          ${
            isCorrect
              ? '✓ Chính xác! Bấm Enter hoặc Space để sang câu tiếp theo.'
              : `✗ Chưa đúng — Đáp án chuẩn: <strong>${escapeHtml(correctLetters || 'Chưa gán')}</strong>`
          }
        </div>`
      : isMulti
        ? `<div class="practice-check-row">
            <button type="button" class="btn-action btn-primary btn-practice-check" data-check-q="${idx}">
              ✓ Kiểm tra đáp án (${selected.length}${expectedCount ? `/${expectedCount}` : ''})
            </button>
          </div>`
        : '';

    const explanationHtml = q.explanation
      ? KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(q.explanation))
      : '';

    const total = this.exam?.questions.length ?? 0;
    const footerNav =
      this.layoutMode === 'single'
        ? `
          <div class="eos-nav-footer">
            <button type="button" class="btn-q-nav" id="btn-practice-prev" ${idx === 0 ? 'disabled' : ''}>← Trước</button>
            <span class="q-indicator-pill">Câu ${idx + 1} / ${total} • Enter/Space để tiếp</span>
            <button type="button" class="btn-q-nav btn-next-main" id="btn-practice-next" ${idx >= total - 1 ? 'disabled' : ''}>Tiếp →</button>
          </div>
        `
        : '';

    return `
      <div class="question-block practice-question-block ${idx === this.activeIndex ? 'active-focus' : ''}" id="q-card-${idx}">
        <div class="q-header">
          <div class="q-header-left">
            <span class="question-title">Câu ${idx + 1}</span>
            <span class="q-badge-type ${isMulti ? 'badge-multi' : ''}">
              ${isMulti ? (expectedCount ? `Chọn ${expectedCount} đáp án` : 'Chọn nhiều đáp án') : 'Cày Source'}
            </span>
          </div>
          <button type="button" class="flag-btn ${isFlagged ? 'active' : ''}" data-flag-q="${idx}">
            <span>${isFlagged ? '🚩 Đã cắm cờ' : '⚑ Cắm cờ'}</span>
          </button>
        </div>
        ${q.passage ? `<div class="passage-box">${KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(q.passage))}</div>` : ''}
        <div class="q-text">${this.renderQuestionStem(q)}</div>
        <div class="options-container">${optionsHtml}</div>
        ${feedbackBanner}
        ${
          isRevealed && explanationHtml
            ? `<div class="explanation show" style="display: block;">
                <div class="exp-header"><strong>💡 Giải thích chi tiết:</strong></div>
                <div class="exp-body">${explanationHtml}</div>
              </div>`
            : ''
        }
        ${footerNav}
      </div>
    `;
  }

  public render(): void {
    if (!this.container || !this.exam) return;
    if (!this.exam.questions.length) {
      this.container.innerHTML = sanitizeHtml('<div class="empty-filter-state">Đề thi chưa có câu hỏi nào.</div>');
      return;
    }

    const topbar = `
      <div class="eos-topbar practice-topbar" role="region" aria-label="Thanh điều khiển luyện tập">
        <div class="eos-topbar-left">
          <span class="eos-mode-badge badge-practice">PRACTICE DRILL</span>
          <span class="eos-exam-title" title="${escapeHtml(this.exam.title)}">${escapeHtml(this.exam.title)}</span>
        </div>
        <div class="eos-topbar-controls">
          <div class="eos-font-group" role="group" aria-label="Điều chỉnh cỡ chữ">
            <button type="button" class="btn-eos-tool" id="btn-practice-font-dec" title="Giảm cỡ chữ" aria-label="Giảm cỡ chữ">A-</button>
            <span class="eos-font-scale-val">${themeManager.getFontScale()}%</span>
            <button type="button" class="btn-eos-tool" id="btn-practice-font-inc" title="Tăng cỡ chữ" aria-label="Tăng cỡ chữ">A+</button>
          </div>
          <button type="button" class="btn-eos-tool" id="btn-practice-layout" title="Chuyển chế độ 1 câu / Tất cả">
            ${this.layoutMode === 'single' ? '☰ Tất cả' : '▣ 1 câu'}
          </button>
        </div>
      </div>
    `;

    const bodyHtml =
      this.layoutMode === 'single'
        ? this.exam.questions[this.activeIndex]
          ? this.renderCard(this.exam.questions[this.activeIndex]!, this.activeIndex)
          : ''
        : this.exam.questions.map((q, idx) => this.renderCard(q, idx)).join('');

    this.container.innerHTML = sanitizeHtml(topbar + bodyHtml);
    this.bindEvents();
    this.highlightActiveQuestion(this.activeIndex);
  }

  private bindEvents(): void {
    if (!this.container) return;

    this.unbindTouchSwipe?.();
    this.unbindTouchSwipe = questionNavigator.bindTouchSwipe(this.container);

    this.container.querySelector('#btn-practice-font-dec')?.addEventListener('click', () => {
      themeManager.adjustFontScale(-1);
    });
    this.container.querySelector('#btn-practice-font-inc')?.addEventListener('click', () => {
      themeManager.adjustFontScale(1);
    });

    this.container.querySelector('#btn-practice-layout')?.addEventListener('click', () => {
      this.layoutMode = this.layoutMode === 'single' ? 'list' : 'single';
      this.render();
    });

    this.container.querySelectorAll<HTMLButtonElement>('.btn-copy-code').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute('data-code') || '';
        let code = raw;
        try {
          code = decodeURIComponent(raw);
        } catch {
          // Keep raw fallback
        }
        void navigator.clipboard?.writeText(code).catch(() => {});
        const label = btn.querySelector('.copy-label');
        if (label) {
          label.textContent = 'Đã chép';
          setTimeout(() => {
            label.textContent = 'Sao chép';
          }, 1500);
        }
      });
    });

    this.container.querySelector('#btn-practice-prev')?.addEventListener('click', () => {
      questionNavigator.prevQuestion();
    });
    this.container.querySelector('#btn-practice-next')?.addEventListener('click', () => {
      questionNavigator.nextQuestion();
    });

    this.container.querySelectorAll('.option').forEach((el) => {
      el.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        const qIdx = parseInt(el.getAttribute('data-q') || '0', 10);
        const optIdx = parseInt(el.getAttribute('data-opt') || '0', 10);

        if (target.closest('.btn-strikethrough')) {
          e.stopPropagation();
          examStateMachine.toggleEliminateOption(qIdx, optIdx);
          this.render();
          return;
        }

        this.handleOptionSelect(qIdx, optIdx);
      });
      el.addEventListener('keydown', (ev) => {
        const key = (ev as KeyboardEvent).key;
        if (key === 'Enter' || key === ' ') {
          ev.preventDefault();
          const qIdx = parseInt(el.getAttribute('data-q') || '0', 10);
          const optIdx = parseInt(el.getAttribute('data-opt') || '0', 10);
          this.handleOptionSelect(qIdx, optIdx);
        }
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-check-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qIdx = parseInt(btn.getAttribute('data-check-q') || '0', 10);
        this.checkedQuestions.add(qIdx);
        this.render();
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-flag-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qIdx = parseInt(btn.getAttribute('data-flag-q') || '0', 10);
        examStateMachine.toggleFlag(qIdx);
        this.render();
      });
    });
  }
}

export const practiceView = new PracticeView();
