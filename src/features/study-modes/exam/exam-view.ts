/**
 * src/features/study-modes/exam/exam-view.ts - Standardized CBT Exam Mode (SAT / THPT Format)
 * Enforces strict examination layout, Split-View passages, and Palette question navigation.
 */

import type { Exam, Question, ExamAttempt } from '../../../shared/types';
import { examStateMachine } from '../../exam-engine/exam-state-machine';
import { questionNavigator } from '../../exam-engine/question-navigator';
import { KaTeXRenderer } from '../../../shared/renderers/katex';
import { CodeRenderer } from '../../../shared/renderers/code';
import { escapeHtml, sanitizeHtml } from '../../../shared/security/sanitizer';
import { scoreGdpt2018Question } from '../../exam-engine/gdpt-scoring';

export class ExamView {
  private exam: Exam | null = null;
  private container: HTMLElement | null = null;
  private isReviewMode: boolean = false;
  private unbindTouchSwipe: (() => void) | null = null;

  constructor() {}

  public isReview(): boolean {
    return this.isReviewMode;
  }

  public init(exam: Exam, containerId: string = 'exam-view-container'): void {
    this.exam = exam;
    this.container = document.getElementById(containerId);
    this.isReviewMode = false;

    const isOfficial = exam.mode === 'official' || exam.examModeStrict === true;
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('azota-official-exam', isOfficial);
    }

    questionNavigator.init(exam.questions.length, {
      onQuestionSelect: (idx) => this.highlightActiveQuestion(idx),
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

  public renderReviewMode(attempt: ExamAttempt, containerId: string = 'exam-view-container'): void {
    if (!this.exam) return;
    this.container = document.getElementById(containerId);
    this.isReviewMode = true;

    questionNavigator.init(this.exam.questions.length, {
      onQuestionSelect: (idx) => this.highlightActiveQuestion(idx),
      onOptionToggle: () => {},
      onFlagToggle: () => {},
    });

    this.renderReviewDom(attempt);
  }

  private renderReviewDom(attempt: ExamAttempt): void {
    if (!this.container || !this.exam) return;

    const answers = attempt.answers || {};
    const tfAnswers = attempt.trueFalseAnswers || {};
    const shortAnswers = attempt.shortAnswers || {};
    const flagged = attempt.flaggedQuestions || [];

    const questionsHtml = this.exam.questions
      .map((q: Question, idx: number) => {
        const selected = answers[idx] || [];
        const isFlagged = flagged.includes(idx);
        const correctAnswers = q.correctAnswer || [];

        let isUnanswered = false;
        let isFullyCorrect = false;
        let correctSummary = correctAnswers.map((a) => String.fromCharCode(65 + a)).join(', ');
        let optionsHtml = '';
        let typeBadgeLabel = q.type === 'multiple' ? 'Chọn nhiều' : 'Một đáp án';

        if (q.type === 'true_false' || q.type === 'true_false_group') {
          typeBadgeLabel = 'Đúng / Sai (4 ý)';
          const subState = tfAnswers[idx] || { a: null, b: null, c: null, d: null };
          isUnanswered = !Object.values(subState).some((v) => v !== null && v !== undefined);
          const graded = scoreGdpt2018Question(q, subState);
          isFullyCorrect = !isUnanswered && graded.isFullyCorrect;
          const items = q.subItems || [];
          correctSummary = items.map((s) => `${s.id}:${s.isCorrect ? 'Đ' : 'S'}`).join(', ');
          optionsHtml = items
            .map((sub) => {
              const userVal = subState[sub.id];
              const match = userVal === sub.isCorrect;
              const optClass = userVal === null || userVal === undefined ? 'option' : match ? 'option correct' : 'option incorrect';
              return `
                <div class="${optClass}" style="cursor: default;">
                  <div class="option-indicator">${sub.id})</div>
                  <div class="option-content">${KaTeXRenderer.renderTextWithMath(sub.text)}</div>
                  <span style="margin-left: auto; font-weight: 700; color: ${match ? '#22c55e' : '#ef4444'};">
                    ${userVal === null || userVal === undefined ? 'Chưa chọn' : userVal ? 'Chọn: Đúng' : 'Chọn: Sai'} (ĐA: ${sub.isCorrect ? 'Đúng' : 'Sai'})
                  </span>
                </div>
              `;
            })
            .join('');
        } else if (q.type === 'short_answer' || q.type === 'fill_in') {
          typeBadgeLabel = 'Trả lời ngắn';
          const userText = (shortAnswers[idx] || '').trim();
          isUnanswered = userText.length === 0;
          const graded = scoreGdpt2018Question(q, userText);
          isFullyCorrect = !isUnanswered && graded.isFullyCorrect;
          correctSummary = q.shortAnswerKey || '';
          optionsHtml = `
            <div class="option ${isUnanswered ? '' : isFullyCorrect ? 'correct' : 'incorrect'}" style="cursor: default;">
              <div class="option-content">
                <strong>Câu trả lời của bạn:</strong> ${escapeHtml(userText || '(Chưa nhập)')}
                <span style="margin-left: 12px; color: #22c55e; font-weight: 700;">✓ Đáp án đúng: ${escapeHtml(q.shortAnswerKey || '--')}</span>
              </div>
            </div>
          `;
        } else {
          isUnanswered = selected.length === 0;
          const graded = scoreGdpt2018Question(q, selected);
          isFullyCorrect = !isUnanswered && graded.isFullyCorrect;
          optionsHtml = q.options
            .map((optText: string, optIdx: number) => {
              const isSel = selected.includes(optIdx);
              const isCorr = correctAnswers.includes(optIdx);
              const optLetter = String.fromCharCode(65 + optIdx);
              const optContent = KaTeXRenderer.renderTextWithMath(optText);

              let optClass = 'option';
              if (isCorr) {
                optClass += ' correct';
              } else if (isSel && !isCorr) {
                optClass += ' incorrect';
              }

              return `
                <div class="${optClass}" data-q="${idx}" data-opt="${optIdx}" style="cursor: default;">
                  <div class="option-indicator">${optLetter}</div>
                  <div class="option-content">${optContent}</div>
                  ${isCorr ? '<span style="margin-left: auto; color: #22c55e; font-weight: 700;">✓ Đáp án đúng</span>' : ''}
                  ${isSel && !isCorr ? '<span style="margin-left: auto; color: #ef4444; font-weight: 700;">✗ Đã chọn sai</span>' : ''}
                </div>
              `;
            })
            .join('');
        }

        const renderedQuestion = KaTeXRenderer.renderTextWithMath(
          CodeRenderer.parseMarkdownCodeBlocks(q.text)
        );

        const explanationHtml = q.explanation
          ? KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(q.explanation))
          : 'Không có lời giải chi tiết cho câu hỏi này.';

        const statusBadge = isFullyCorrect
          ? `<span style="background: rgba(34, 197, 94, 0.15); color: #22c55e; border: 1px solid #22c55e; font-size: 0.78rem; font-weight: 700; padding: 3px 8px; border-radius: 6px;">✓ ĐÚNG</span>`
          : isUnanswered
          ? `<span style="background: rgba(148, 163, 184, 0.15); color: #94a3b8; border: 1px solid #94a3b8; font-size: 0.78rem; font-weight: 700; padding: 3px 8px; border-radius: 6px;">⚠️ CHƯA LÀM</span>`
          : `<span style="background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid #ef4444; font-size: 0.78rem; font-weight: 700; padding: 3px 8px; border-radius: 6px;">✗ SAI (ĐA: ${escapeHtml(correctSummary)})</span>`;

        const passageHtml = q.passage
          ? `
            <div class="sat-passage-pane">
              <div class="passage-header">Đoạn văn đọc hiểu / Tư liệu tham khảo</div>
              <div class="passage-content">${KaTeXRenderer.renderTextWithMath(q.passage)}</div>
            </div>
          `
          : '';

        const mobileTabsHtml = q.passage
          ? `
            <div class="mobile-passage-tabs" role="tablist" aria-label="Khung đọc hiểu và câu hỏi">
              <button type="button" role="tab" class="passage-tab-btn active" data-tab="question" data-q="${idx}" aria-selected="true">
                📝 Câu hỏi & Đáp án
              </button>
              <button type="button" role="tab" class="passage-tab-btn" data-tab="passage" data-q="${idx}" aria-selected="false">
                📖 Đoạn văn đọc hiểu
              </button>
            </div>
          `
          : '';

        return `
          <div class="question-block cbt-exam-card review-mode-card ${q.passage ? 'has-split-passage' : ''}" id="q-card-${idx}">
            ${mobileTabsHtml}
            <div class="cbt-split-container active-pane-question">
              ${passageHtml}
              <div class="sat-question-pane">
                <div class="q-header">
                  <div class="q-header-left" style="display: flex; align-items: center; gap: 8px;">
                    <span class="question-title">Câu ${idx + 1}</span>
                    <span class="q-badge-type">${typeBadgeLabel}</span>
                    ${statusBadge}
                  </div>
                  <div style="font-size: 0.82rem; color: #94a3b8;">
                    ${isFlagged ? '🚩 Đã cắm cờ' : ''}
                  </div>
                </div>
                <div class="q-text">${renderedQuestion}</div>
                <div class="options-container">${optionsHtml}</div>
                <div class="explanation show" style="display: block; margin-top: 14px; background: rgba(0, 240, 255, 0.05); border-left: 3px solid #00f0ff; padding: 12px 16px; border-radius: 8px;">
                  <div style="font-weight: 700; color: #00f0ff; margin-bottom: 6px;">💡 Lời giải & Giải thích chi tiết:</div>
                  <div style="line-height: 1.6; font-size: 0.92rem; color: var(--text-color);">${explanationHtml}</div>
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    this.container.innerHTML = sanitizeHtml(questionsHtml);

    // Bind touch & passage tabs (clean up prior touch swipe listeners first)
    this.unbindTouchSwipe?.();
    this.unbindTouchSwipe = questionNavigator.bindTouchSwipe(this.container);
    this.container.querySelectorAll<HTMLButtonElement>('.passage-tab-btn').forEach((tabBtn) => {
      tabBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tab = (tabBtn.getAttribute('data-tab') || 'question') as 'passage' | 'question';
        const qIdx = parseInt(tabBtn.getAttribute('data-q') || '0', 10);
        this.switchPassageTab(qIdx, tab);
      });
    });
  }

  public render(): void {
    if (!this.container || !this.exam) return;

    const attempt = examStateMachine.getAttempt();
    const answers = attempt?.answers || {};
    const tfAnswers = attempt?.trueFalseAnswers || {};
    const shortAnswers = attempt?.shortAnswers || {};
    const flagged = attempt?.flaggedQuestions || [];

    const totalCount = this.exam.questions.length;
    const answeredCount = Object.values(answers).filter((arr) => Array.isArray(arr) && arr.length > 0).length;

    const topbarHtml = `
      <div class="azota-exam-topbar" role="region" aria-label="Thanh trạng thái bài thi">
        <div class="azota-exam-topbar-left">
          <span class="azota-official-badge">${this.exam.mode === 'official' ? '🛡️ PHÒNG THI AZOTA' : '📝 BÀI THI CBT'}</span>
          <span class="azota-exam-title-compact" title="${escapeHtml(this.exam.title)}">${escapeHtml(this.exam.title)}</span>
        </div>
        <div class="azota-exam-topbar-right">
          <span class="azota-progress-pill" id="azota-topbar-progress">Đã làm ${answeredCount}/${totalCount}</span>
          <button type="button" class="btn-azota-submit-top" id="btn-azota-topbar-submit">Nộp bài</button>
        </div>
      </div>
    `;

    const questionsHtml = this.exam.questions
      .map((q: Question, idx: number) => {
        const selected = answers[idx] || [];
        const isFlagged = flagged.includes(idx);

        const renderedQuestion = KaTeXRenderer.renderTextWithMath(
          CodeRenderer.parseMarkdownCodeBlocks(q.text)
        );

        let bodyInputHtml = '';
        let typeBadgeLabel = 'Một đáp án';

        if (q.type === 'true_false_group') {
          typeBadgeLabel = 'Đúng / Sai (4 ý)';
          const subState = tfAnswers[idx] || { a: null, b: null, c: null, d: null };
          const items =
            q.subItems && q.subItems.length > 0
              ? q.subItems
              : (['a', 'b', 'c', 'd'] as const).map((id, sIdx) => ({
                  id,
                  text: q.options[sIdx] || `Ý ${id.toUpperCase()}`,
                  isCorrect: false,
                }));

          bodyInputHtml = `
            <div class="tf-group-table">
              ${items
                .map((sub) => {
                  const currentVal = subState[sub.id];
                  const subText = KaTeXRenderer.renderTextWithMath(sub.text);
                  return `
                    <div class="tf-sub-row">
                      <div class="tf-sub-label">
                        <span class="tf-sub-letter">${sub.id})</span>
                        <span>${subText}</span>
                      </div>
                      <div class="tf-sub-actions">
                        <button type="button" class="tf-toggle-btn ${currentVal === true ? 'active-true' : ''}" data-q="${idx}" data-sub="${sub.id}" data-val="true" aria-pressed="${currentVal === true}">Đúng</button>
                        <button type="button" class="tf-toggle-btn ${currentVal === false ? 'active-false' : ''}" data-q="${idx}" data-sub="${sub.id}" data-val="false" aria-pressed="${currentVal === false}">Sai</button>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `;
        } else if (q.type === 'short_answer' || q.type === 'fill_in') {
          typeBadgeLabel = 'Trả lời ngắn';
          const curText = shortAnswers[idx] || '';
          bodyInputHtml = `
            <div class="short-answer-input-wrap">
              <label for="short-ans-${idx}" class="short-answer-hint">Nhập đáp án số hoặc chuỗi ngắn (VD: 12.5 hoặc -4):</label>
              <input type="text" id="short-ans-${idx}" class="short-answer-input" data-q="${idx}" value="${escapeHtml(curText)}" placeholder="Nhập câu trả lời..." autocomplete="off" />
            </div>
          `;
        } else {
          typeBadgeLabel = q.type === 'multiple' ? 'Chọn nhiều' : 'Một đáp án';
          const optionsHtml = q.options
            .map((optText: string, optIdx: number) => {
              const isSel = selected.includes(optIdx);
              const optLetter = String.fromCharCode(65 + optIdx);
              const optContent = KaTeXRenderer.renderTextWithMath(optText);

              return `
                <div class="option ${isSel ? 'selected' : ''}" tabindex="0" role="button" aria-pressed="${isSel}" data-q="${idx}" data-opt="${optIdx}">
                  <div class="option-indicator">${optLetter}</div>
                  <div class="option-content">${optContent}</div>
                </div>
              `;
            })
            .join('');
          bodyInputHtml = `<div class="options-container">${optionsHtml}</div>`;
        }

        // Split view container if passage exists (Digital SAT format)
        const passageHtml = q.passage
          ? `
            <div class="sat-passage-pane">
              <div class="passage-header">Đoạn văn đọc hiểu / Tư liệu tham khảo</div>
              <div class="passage-content">${KaTeXRenderer.renderTextWithMath(q.passage)}</div>
            </div>
          `
          : '';

        const mobileTabsHtml = q.passage
          ? `
            <div class="mobile-passage-tabs" role="tablist" aria-label="Khung đọc hiểu và câu hỏi">
              <button type="button" role="tab" class="passage-tab-btn active" data-tab="question" data-q="${idx}" aria-selected="true">
                📝 Câu hỏi & Đáp án
              </button>
              <button type="button" role="tab" class="passage-tab-btn" data-tab="passage" data-q="${idx}" aria-selected="false">
                📖 Đoạn văn đọc hiểu
              </button>
            </div>
          `
          : '';

        return `
          <div class="question-block cbt-exam-card ${q.passage ? 'has-split-passage' : ''}" id="q-card-${idx}">
            ${mobileTabsHtml}
            <div class="cbt-split-container active-pane-question">
              ${passageHtml}
              <div class="sat-question-pane">
                <div class="q-header">
                  <div class="q-header-left">
                    <span class="question-title">Câu ${idx + 1}</span>
                    <span class="q-badge-type">${typeBadgeLabel}</span>
                  </div>
                  <button type="button" class="flag-btn ${isFlagged ? 'active' : ''}" data-q="${idx}">
                    <span>${isFlagged ? '🚩 Đã gắn cờ' : '🏳 Cắm cờ'}</span>
                  </button>
                </div>
                <div class="q-text">${renderedQuestion}</div>
                ${bodyInputHtml}
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    this.container.innerHTML = sanitizeHtml(topbarHtml + questionsHtml);
    this.bindEvents();
  }

  public switchPassageTab(qIdx: number, tab: 'passage' | 'question'): void {
    const card = document.getElementById(`q-card-${qIdx}`);
    if (!card) return;
    const splitContainer = card.querySelector('.cbt-split-container');
    if (!splitContainer) return;

    card.querySelectorAll<HTMLButtonElement>('.passage-tab-btn').forEach((btn) => {
      const isTarget = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('active', isTarget);
      btn.setAttribute('aria-selected', isTarget ? 'true' : 'false');
    });

    if (tab === 'passage') {
      splitContainer.classList.add('active-pane-passage');
      splitContainer.classList.remove('active-pane-question');
    } else {
      splitContainer.classList.remove('active-pane-passage');
      splitContainer.classList.add('active-pane-question');
    }
  }

  private bindEvents(): void {
    if (!this.container) return;

    this.unbindTouchSwipe?.();
    this.unbindTouchSwipe = questionNavigator.bindTouchSwipe(this.container);

    // Topbar Submit CTA (routes through confirmation modal button if present)
    this.container.querySelector('#btn-azota-topbar-submit')?.addEventListener('click', () => {
      const mainSubmitBtn = (
        document.getElementById('finish-btn') ||
        document.getElementById('txt-btn-submit-aside') ||
        document.getElementById('submit-btn')
      ) as HTMLButtonElement | null;
      if (mainSubmitBtn) {
        mainSubmitBtn.click();
      } else {
        void examStateMachine.submit();
      }
    });

    // Option clicks & keyboard activation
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

    // GDPT 2018 True/False 4-sub-item toggles
    this.container.querySelectorAll<HTMLButtonElement>('.tf-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qIdx = parseInt(btn.getAttribute('data-q') || '0', 10);
        const sub = (btn.getAttribute('data-sub') || 'a') as 'a' | 'b' | 'c' | 'd';
        const val = btn.getAttribute('data-val') === 'true';
        examStateMachine.setTrueFalseAnswer(qIdx, sub, val);

        const row = btn.closest('.tf-sub-row');
        row?.querySelectorAll('.tf-toggle-btn').forEach((b) => {
          const isTrueBtn = b.getAttribute('data-val') === 'true';
          const isActive = isTrueBtn === val;
          b.classList.toggle('active-true', isActive && val);
          b.classList.toggle('active-false', isActive && !val);
          b.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
        this.updateQuestionDom(qIdx);
      });
    });

    // GDPT 2018 Short Answer input
    this.container.querySelectorAll<HTMLInputElement>('.short-answer-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const qIdx = parseInt(inp.getAttribute('data-q') || '0', 10);
        examStateMachine.setShortAnswer(qIdx, inp.value);
        this.updateQuestionDom(qIdx);
      });
    });

    // Mobile passage tabs
    this.container.querySelectorAll<HTMLButtonElement>('.passage-tab-btn').forEach((tabBtn) => {
      tabBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tab = (tabBtn.getAttribute('data-tab') || 'question') as 'passage' | 'question';
        const qIdx = parseInt(tabBtn.getAttribute('data-q') || '0', 10);
        this.switchPassageTab(qIdx, tab);
      });
    });

    // Flag button clicks
    this.container.querySelectorAll('.flag-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const qIdx = parseInt(btn.getAttribute('data-q') || '0', 10);
        examStateMachine.toggleFlag(qIdx);
        this.updateQuestionDom(qIdx);

        // 0ms instant counter sync for #flt-flagged and Question Palette
        const attempt = examStateMachine.getAttempt();
        const flaggedCount = attempt?.flaggedQuestions.length || 0;
        const fltFlagged = document.getElementById('flt-flagged');
        if (fltFlagged) {
          fltFlagged.textContent = `Cần xem 🚩 (${flaggedCount})`;
        }
        const app = (window as unknown as { OmniQuizAppInstance?: { syncQuestionPaletteAndCounters: () => void } }).OmniQuizAppInstance;
        app?.syncQuestionPaletteAndCounters();
      });
    });
  }

  private updateQuestionDom(qIdx: number): void {
    const card = document.getElementById(`q-card-${qIdx}`);
    if (!card) return;

    const attempt = examStateMachine.getAttempt();
    const selected = attempt?.answers[qIdx] || [];
    const isFlagged = attempt?.flaggedQuestions.includes(qIdx) || false;

    // Update options selection
    card.querySelectorAll('.option').forEach((optEl) => {
      const optIdx = parseInt(optEl.getAttribute('data-opt') || '-1', 10);
      optEl.classList.toggle('selected', selected.includes(optIdx));
    });

    // Update flag button
    const flagBtn = card.querySelector('.flag-btn');
    if (flagBtn) {
      flagBtn.classList.toggle('active', isFlagged);
      const span = flagBtn.querySelector('span');
      if (span) span.textContent = isFlagged ? '🚩 Đã gắn cờ' : '🏳 Cắm cờ';
    }

    // Trigger palette button update
    const paletteBtn = document.getElementById(`palette-btn-${qIdx}`);
    if (paletteBtn) {
      paletteBtn.classList.toggle('answered-exam', selected.length > 0);
      paletteBtn.classList.toggle('flagged', isFlagged);
    }

    // Update topbar progress pill live
    const progressEl = document.getElementById('azota-topbar-progress');
    if (progressEl && this.exam && attempt) {
      const answeredCount = Object.values(attempt.answers).filter((arr) => Array.isArray(arr) && arr.length > 0).length;
      progressEl.textContent = `Đã làm ${answeredCount}/${this.exam.questions.length}`;
    }
  }

  private highlightActiveQuestion(index: number): void {
    document.querySelectorAll('.question-block').forEach((el) => el.classList.remove('active-focus'));
    const target = document.getElementById(`q-card-${index}`);
    target?.classList.add('active-focus');

    document.querySelectorAll('.palette-btn').forEach((b) => b.classList.remove('active-current'));
    const paletteBtn = document.getElementById(`palette-btn-${index}`);
    paletteBtn?.classList.add('active-current');
  }
}

export const examView = new ExamView();
