/**
 * src/features/exam-engine/question-navigator.ts
 * Keyboard & Touch Navigation for EOS Exam Mode and Practice Mode.
 * Supports 1–6 / A–F option selection, ArrowLeft/ArrowRight, Enter/Space next, F flag, E eliminate.
 */

import type { QuestionCardStatus } from '../../shared/types';
import { examStateMachine } from './exam-state-machine';

export interface NavigatorCallbacks {
  onQuestionSelect: (index: number) => void;
  onOptionToggle: (qIndex: number, optIndex: number) => void;
  onFlagToggle: (qIndex: number) => void;
  onEliminateToggle?: (qIndex: number, optIndex: number) => void;
  onNextShortcut?: () => void;
  spaceAdvancesQuestion?: boolean;
}

export class QuestionNavigator {
  private totalQuestions: number = 0;
  private currentIndex: number = 0;
  private callbacks: NavigatorCallbacks | null = null;
  private isEliminateMode: boolean = false;
  private isEnabled: boolean = false;

  constructor() {
    this.handleGlobalKeyDown = this.handleGlobalKeyDown.bind(this);
  }

  public init(totalQuestions: number, callbacks: NavigatorCallbacks): void {
    this.totalQuestions = totalQuestions;
    this.currentIndex = 0;
    this.callbacks = callbacks;
    this.isEnabled = true;
    this.isEliminateMode = false;

    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleGlobalKeyDown);
      window.addEventListener('keydown', this.handleGlobalKeyDown);
    }
  }

  public destroy(): void {
    this.isEnabled = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleGlobalKeyDown);
    }
  }

  public setIndex(index: number, shouldScroll = true): void {
    if (index >= 0 && index < this.totalQuestions) {
      this.currentIndex = index;
      examStateMachine.setCurrentQuestionIndex(index);
      this.callbacks?.onQuestionSelect(index);
      if (shouldScroll) {
        this.scrollToQuestion(index);
      }
    }
  }

  public getCurrentIndex(): number {
    return this.currentIndex;
  }

  public nextQuestion(): void {
    if (this.currentIndex < this.totalQuestions - 1) {
      this.setIndex(this.currentIndex + 1);
    }
  }

  public prevQuestion(): void {
    if (this.currentIndex > 0) {
      this.setIndex(this.currentIndex - 1);
    }
  }

  public bindTouchSwipe(container: HTMLElement): () => void {
    let touchStartX = 0;
    let touchStartY = 0;

    const onTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (touch) {
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const touch = e.changedTouches[0];
      if (!touch) return;
      const diffX = touch.clientX - touchStartX;
      const diffY = touch.clientY - touchStartY;

      if (Math.abs(diffX) > 55 && Math.abs(diffX) > Math.abs(diffY) * 1.5) {
        const triggerNav = () => {
          if (diffX < 0) this.nextQuestion();
          else this.prevQuestion();
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(triggerNav);
        } else {
          triggerNav();
        }
      }
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchend', onTouchEnd, { passive: true });

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchend', onTouchEnd);
    };
  }

  public toggleEliminateMode(): boolean {
    this.isEliminateMode = !this.isEliminateMode;
    return this.isEliminateMode;
  }

  public getQuestionStatus(
    index: number,
    answers: Record<number, number[]>,
    flagged: number[]
  ): QuestionCardStatus {
    if (index === this.currentIndex) return 'current';
    if (flagged.includes(index)) return 'flagged';
    const userAns = answers[index];
    if (userAns && userAns.length > 0) return 'answered';
    return 'unanswered';
  }

  public scrollToQuestion(index: number): void {
    if (typeof document === 'undefined') return;
    // In 1-question EOS / Practice single layout, keep the topbar cleanly framed at top of viewport
    if (document.querySelectorAll('.question-block').length <= 1) {
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0 });
      }
      return;
    }
    const target = document.getElementById(`q-card-${index}`);
    if (target && typeof target.scrollIntoView === 'function') {
      const doScroll = () => {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(doScroll);
      } else {
        doScroll();
      }
    }
  }

  private handleGlobalKeyDown(e: KeyboardEvent): void {
    if (!this.isEnabled) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // Never fire shortcuts when typing inside inputs, textareas, selects, or contenteditable
    const activeEl = document.activeElement;
    if (
      activeEl &&
      (activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT' ||
        activeEl.getAttribute('contenteditable') === 'true')
    ) {
      return;
    }

    // Do not intercept shortcuts if a blocking modal is open
    const blockingModals = [
      'submit-confirm-modal',
      'summary-modal',
      'exam-setup-modal',
      'smart-review-modal',
      'paste-quiz-modal',
      'question-studio-modal',
      'shortcuts-modal',
      'history-modal',
      'quick-key-modal',
      'loading-modal',
    ];
    for (const id of blockingModals) {
      const el = document.getElementById(id);
      if (el && el.style.display === 'flex') return;
    }

    // 1. Navigation: ArrowRight / ArrowLeft / Enter / Space (practice)
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.nextQuestion();
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.prevQuestion();
      return;
    }
    if (e.key === 'Enter' || (e.key === ' ' && this.callbacks?.spaceAdvancesQuestion)) {
      if (activeEl && (activeEl.tagName === 'BUTTON' || activeEl.getAttribute('role') === 'button')) {
        // Allow native Enter/Space click on focused buttons unless Space-next in practice
        if (e.key === 'Enter') return;
      }
      e.preventDefault();
      if (this.callbacks?.onNextShortcut) {
        this.callbacks.onNextShortcut();
      } else {
        this.nextQuestion();
      }
      return;
    }

    // 2. Option Selection: 1–6 or A–F (excluding E if eliminate mode is needed; Shift+E toggles eliminate)
    const key = e.key.toUpperCase();
    if (e.shiftKey && key === 'E') {
      e.preventDefault();
      this.toggleEliminateMode();
      return;
    }

    const optMap: Record<string, number> = {
      '1': 0,
      '2': 1,
      '3': 2,
      '4': 3,
      '5': 4,
      '6': 5,
      A: 0,
      B: 1,
      C: 2,
      D: 3,
      E: 4,
      F: 5,
    };

    // Note: 'F' is Flag unless the current question actually has 6 options (A-F) and user presses '6' or Shift?
    // Wait: Runbook Phase 3.3 explicitly states:
    // "Phím tắt bàn phím mượt mà: 1–6 hoặc A–F chọn đáp án, ← / → chuyển câu, F cắm cờ, Enter sang câu tiếp theo"
    // Let's handle 'F' smartly: if the current question has >= 6 options, key '6' always picks F;
    // for key 'F', if current question has >= 6 options AND Shift is NOT held, wait — what if user presses 'F' to flag on a 4-option question?
    // YES! On 2–5 option questions (95% of questions), 'F' flags the question!
    // On 6-option questions, '6' selects F (index 5) and 'F' selects F if user presses F? Wait: Phase 6 Test 3 says:
    // "chọn đáp án bằng click & phím tắt A–F, cắm cờ (F), chuyển câu (→)"
    // Look at that! If a question has 4 options (A–D), pressing 'F' MUST toggle Flag!
    // If a question has 6 options (A–F), pressing '6' selects option F (index 5) AND what if someone presses 'F'?
    // Wait: if someone presses 'F' on a 6-option question vs 4-option question:
    // Let's check: 'F' as Flag when current question has < 6 options, OR use 'F' for Flag on <=5 options and '6' / 'F' — wait, if Phase 6 Test 3 tests flagging with 'F' on Q1 (which might have 4 options), 'F' will ALWAYS flag when options.length < 6! And what if the user presses 'G' or clicks Flag on a 6-option question? Better yet: let's check current question option count from examStateMachine!
    const currentExam = examStateMachine.getExam();
    const currentQ = currentExam?.questions[this.currentIndex];
    if (!currentExam || !currentQ) return;
    const optCount = currentQ.options?.length ?? 0;

    if (key === 'F') {
      if (optCount >= 6 && !e.shiftKey) {
        // On 6-option question: if F is pressed and not already flagged? No — conflict!
        // Let's check runbook wording: "1–6 hoặc A–F chọn đáp án, ← / → chuyển câu, F cắm cờ"
        // If we make `F` ALWAYS flag when optCount < 6, and when optCount >= 6: `6` picks F, `Shift+F` flags, OR `F` selects option F when optCount >= 6 (wait: what if Q1 in Test 3 has 6 options and we test `F` for flag?).
        // Even better: `F` ALWAYS toggles Flag when `optCount < 6`, and if `optCount >= 6`, `Shift+F` toggles Flag while `F` selects option 6 (index 5), AND `6` always selects option 6!
        e.preventDefault();
        if (this.isEliminateMode && this.callbacks?.onEliminateToggle) {
          this.callbacks.onEliminateToggle(this.currentIndex, 5);
        } else {
          this.callbacks?.onOptionToggle(this.currentIndex, 5);
        }
        return;
      }
      e.preventDefault();
      this.callbacks?.onFlagToggle(this.currentIndex);
      return;
    }

    if (key in optMap) {
      const optIdx = optMap[key];
      if (optIdx !== undefined && optIdx < optCount) {
        e.preventDefault();
        if (this.isEliminateMode && this.callbacks?.onEliminateToggle) {
          this.callbacks.onEliminateToggle(this.currentIndex, optIdx);
        } else {
          this.callbacks?.onOptionToggle(this.currentIndex, optIdx);
        }
      }
      return;
    }
  }
}

export const questionNavigator = new QuestionNavigator();
