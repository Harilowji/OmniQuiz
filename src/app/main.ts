/**
 * src/app/main.ts - OmniQuiz FE Application Entrypoint
 * Local-first FPT University Final Exam (FE / EOS Client) practice & mock-exam orchestrator.
 */

import 'katex/dist/katex.min.css';
import { localDB } from '../shared/db/dexie-db';
import { getPreloadedSampleExams, getSampleExamByKey } from '../shared/sample-banks';
import type { Exam, ExamAttempt, ExamSelectionMode, ExamSliceConfig, StudyMode } from '../shared/types';
import { examStateMachine } from '../features/exam-engine/exam-state-machine';
import { questionNavigator } from '../features/exam-engine/question-navigator';
import { sliceOrSampleExam } from '../features/exam-engine/exam-shuffle';
import {
  analyticsService,
  createExamWrongQuestionsSession,
  createFlaggedQuestionsRetryExam,
  createWrongQuestionsRetryExam,
  FE_PASS_THRESHOLD,
  isQuestionCorrect,
} from '../features/analytics/analytics-service';
import { lobbyView } from '../features/lobby/lobby-view';
import { examView } from '../features/study-modes/exam/exam-view';
import { practiceView } from '../features/study-modes/practice/practice-view';
import { themeManager } from '../features/theme/theme-manager';
import { showResultsModal as renderResultsModal } from './results-modal';
import { errorTracker } from '../shared/telemetry/error-tracker';
import { escapeHtml } from '../shared/security/sanitizer';

export class OmniQuizApp {
  private currentExam: Exam | null = null;
  private currentMode: StudyMode = 'exam';
  private pendingExam: Exam | null = null;
  private setupSelectedMode: StudyMode = 'exam';
  private setupSelectedDuration: number = 60;
  private setupSelectionMode: ExamSelectionMode = 'all';
  private setupRandomCount: number = 50;
  private lastSubmittedAttempt: ExamAttempt | null = null;
  private isReviewMode: boolean = false;
  private isSubmittingExam: boolean = false;
  private globalListenersBound: boolean = false;
  private questionStudioMod: typeof import('../features/editor/question-studio').questionStudio | null = null;
  private smartReviewMod: typeof import('../features/parser/smart-review-editor').smartReviewEditor | null = null;

  public async bootstrap(): Promise<void> {
    errorTracker.init();
    themeManager.init();
    this.setupNetworkMonitoring();

    await this.seedInitialDatabases();
    this.initLobby();
    this.setIdleState();
    await this.checkCrashRecovery();
    this.bindGlobalEventListeners();
  }

  private async seedInitialDatabases(): Promise<void> {
    try {
      const existing = await localDB.getAllExams();
      if (existing.length === 0) {
        const samples = await getPreloadedSampleExams();
        for (const exam of samples) {
          await localDB.saveExam(exam);
        }
      }
    } catch (err) {
      console.warn('[Seed Initial DB Warning]', err);
    }
  }

  private initLobby(): void {
    lobbyView.init({
      onFilesSelected: async (files: File[]) => {
        await this.handleFileUpload(files);
      },
      onFileSelected: async (file: File) => {
        await this.handleFileUpload([file]);
      },
      onPasteTextSubmitted: async (rawText, title, courseCode) => {
        await this.handlePasteText(rawText, title, courseCode);
      },
      onSampleSelected: async (sampleKey: string) => {
        await this.loadSampleExam(sampleKey);
      },
      onOpenExam: (exam: Exam) => {
        this.openExamSetupModal(exam);
      },
      onReviewWrongQuestions: (exam: Exam, wrongQuestionIds: string[]) => {
        const retryExam = createExamWrongQuestionsSession(exam, wrongQuestionIds);
        if (retryExam) {
          this.currentMode = 'practice';
          themeManager.showToast(
            `🎯 Ôn tập ${retryExam.questions.length} câu sai — trả lời đúng 2 lần liên tiếp để tự gỡ!`
          );
          void this.loadExam(retryExam);
        }
      },
      onEditExam: async (exam: Exam) => {
        const { questionStudio } = await import('../features/editor/question-studio');
        this.questionStudioMod = questionStudio;
        questionStudio.open(exam, (updated) => {
          void lobbyView.renderLibrary();
          this.openExamSetupModal(updated);
        });
      },
      onOpenStudioNew: async () => {
        const { questionStudio } = await import('../features/editor/question-studio');
        this.questionStudioMod = questionStudio;
        questionStudio.open(null, (created) => {
          void lobbyView.renderLibrary();
          this.openExamSetupModal(created);
        });
      },
    });
  }

  public async loadSampleExam(sampleKey: string): Promise<void> {
    let exam = await localDB.getExamById(sampleKey);
    if (!exam) {
      exam = await getSampleExamByKey(sampleKey);
      if (exam) {
        await localDB.saveExam(exam);
        await lobbyView.renderLibrary();
      }
    }
    if (exam) {
      this.openExamSetupModal(exam);
    }
  }

  public async handleFileUpload(fileOrFiles: File | File[]): Promise<void> {
    const files = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
    if (files.length === 0) return;

    const loadingModal = document.getElementById('loading-modal');
    const loadingStep = document.getElementById('loading-modal-step');
    const loadingBar = document.getElementById('loading-progress-bar');
    const loadingNum = document.getElementById('loading-progress-num');

    try {
      if (loadingModal) loadingModal.style.display = 'flex';
      if (loadingBar) loadingBar.style.width = '10%';
      if (loadingNum) loadingNum.textContent = '10%';
      if (loadingStep) {
        loadingStep.textContent =
          files.length > 1
            ? `Đang đọc song song ${files.length} tệp đề thi...`
            : `Đang đọc tệp ${files[0]!.name}...`;
      }

      const { documentParserService } = await import('../features/parser/document-parser');
      const report = await documentParserService.parseMultipleFilesWithReport(
        files,
        undefined,
        (pct, status) => {
          if (loadingStep) loadingStep.textContent = status;
          if (loadingBar) loadingBar.style.width = `${pct}%`;
          if (loadingNum) loadingNum.textContent = `${pct}%`;
        }
      );

      if (loadingModal) loadingModal.style.display = 'none';

      if (files.length > 1) {
        themeManager.showToast(
          `📚 Đã gộp ${files.length} file (${report.exam.questions.length} câu${
            report.duplicateCount ? `, ${report.duplicateCount} câu trùng` : ''
          })`
        );
      }

      const { smartReviewEditor } = await import('../features/parser/smart-review-editor');
      this.smartReviewMod = smartReviewEditor;
      smartReviewEditor.open(report, async (verifiedExam) => {
        await localDB.saveExam(verifiedExam);
        await lobbyView.renderLibrary();
        this.openExamSetupModal(verifiedExam);
      });
    } catch (err: unknown) {
      if (loadingModal) loadingModal.style.display = 'none';
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Không thể đọc file đề thi. Vui lòng kiểm tra định dạng DOCX/PDF/TXT/CSV/TSV/JSON.';
      themeManager.showToast(msg);
    }
  }

  public async handlePasteText(rawText: string, title: string, courseCode?: string): Promise<void> {
    try {
      const { documentParserService } = await import('../features/parser/document-parser');
      const report = documentParserService.parseRawTextWithReport(rawText, title, courseCode);
      const { smartReviewEditor } = await import('../features/parser/smart-review-editor');
      this.smartReviewMod = smartReviewEditor;
      smartReviewEditor.open(report, async (verifiedExam) => {
        await localDB.saveExam(verifiedExam);
        await lobbyView.renderLibrary();
        this.openExamSetupModal(verifiedExam);
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Không thể phân tích nội dung vừa dán.';
      themeManager.showToast(msg);
    }
  }

  public openExamSetupModal(exam: Exam): void {
    this.pendingExam = exam;
    this.setupSelectedMode = 'exam';
    this.setupSelectedDuration = exam.durationMinutes === 0 ? 0 : exam.durationMinutes || 60;
    this.setupSelectionMode = 'all';
    this.setupRandomCount = Math.min(50, exam.questions.length);

    const modal = document.getElementById('exam-setup-modal');
    if (!modal) {
      void this.loadExam(exam);
      return;
    }

    const total = exam.questions.length;
    const titleEl = document.getElementById('setup-exam-title');
    if (titleEl) titleEl.textContent = exam.title;

    const metaEl = document.getElementById('setup-exam-meta');
    if (metaEl) {
      metaEl.textContent = `${total} câu hỏi • Mã môn: ${exam.courseCode || exam.subject || 'FE'}`;
    }

    document.querySelectorAll('.setup-mode-card').forEach((card) => {
      card.classList.toggle('active', card.getAttribute('data-mode') === this.setupSelectedMode);
    });

    // Reset slice controls
    document.querySelectorAll('.slice-mode-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-slice') === 'all');
    });
    const randomPane = document.getElementById('setup-random-pane');
    const rangePane = document.getElementById('setup-range-pane');
    if (randomPane) randomPane.style.display = 'none';
    if (rangePane) rangePane.style.display = 'none';

    const randomInput = document.getElementById('setup-random-count') as HTMLInputElement | null;
    if (randomInput) {
      randomInput.max = String(total);
      randomInput.value = String(Math.min(50, total));
    }

    const rangeStart = document.getElementById('setup-range-start') as HTMLInputElement | null;
    const rangeEnd = document.getElementById('setup-range-end') as HTMLInputElement | null;
    if (rangeStart) {
      rangeStart.max = String(total);
      rangeStart.value = '1';
    }
    if (rangeEnd) {
      rangeEnd.max = String(total);
      rangeEnd.value = String(Math.min(50, total));
    }

    document.querySelectorAll('.duration-chip').forEach((chip) => {
      const mins = parseInt(chip.getAttribute('data-mins') || '60', 10);
      chip.classList.toggle('active', mins === this.setupSelectedDuration);
    });

    const durationSection = document.getElementById('setup-duration-section');
    if (durationSection) durationSection.style.display = 'block';

    modal.style.display = 'flex';
  }

  public setIdleState(): void {
    examStateMachine.reset();
    questionNavigator.destroy();
    examView.destroy();
    practiceView.destroy();
    this.isSubmittingExam = false;
    this.currentExam = null;
    this.pendingExam = null;
    this.lastSubmittedAttempt = null;
    this.isReviewMode = false;

    const idsToHide = [
      'exam-setup-modal',
      'submit-confirm-modal',
      'summary-modal',
      'stats-section',
      'palette-section',
      'exam-container',
      'practice-container',
      'flashcard-section',
      'exam-active-controls',
      'btn-mobile-palette-toggle',
      'palette-drawer-backdrop',
      'flt-incorrect',
    ];
    idsToHide.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    ['exam-container', 'practice-container', 'flashcard-deck-container', 'palette-grid'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = '';
    });

    document.getElementById('palette-section')?.classList.remove('mobile-drawer');
    document.body.classList.remove('quiz-active');
    lobbyView.show();
  }

  private async checkCrashRecovery(): Promise<void> {
    try {
      const active = await localDB.loadActiveSession();
      if (!active || active.attempt.isCompleted || !active.exam?.questions?.length) return;

      const now = Date.now();
      const durationMinutes =
        active.exam.durationMinutes ||
        (active.attempt.totalDurationSeconds ? Math.round(active.attempt.totalDurationSeconds / 60) : 0);
      const startTime = Number(active.attempt.startedAt) || now;

      if (active.attempt.mode === 'exam' && durationMinutes > 0) {
        const deadline = startTime + durationMinutes * 60 * 1000;
        if (now >= deadline) {
          this.currentExam = active.exam;
          this.currentMode = active.attempt.mode;
          await examStateMachine.recoverExpiredSession(active.exam, active.attempt, {
            onStateChange: () => {},
            onTimerTick: (t, w, u) => this.updateTimerDisplay(t, w, u),
            onAnswerChange: (qIdx) => this.updateQuestionPalette(qIdx),
            onAutoSaved: () => {},
            onExamSubmitted: (att) => void this.handleExamSubmitted(att),
          });
          themeManager.showToast('Phiên thi cũ đã hết thời gian và được tự động nộp bài.');
          return;
        }
        active.attempt.timeRemainingSeconds = Math.max(0, Math.floor((deadline - now) / 1000));
      }

      const banner = document.getElementById('recovery-banner');
      const titleEl = document.getElementById('recovery-exam-title');
      if (titleEl) {
        titleEl.textContent = `"${active.exam.title}" (${active.exam.questions.length} câu)`;
      }
      if (banner) {
        banner.style.display = 'flex';
        document.getElementById('btn-recovery-resume')?.addEventListener(
          'click',
          () => {
            banner.style.display = 'none';
            this.currentMode = active.attempt.mode;
            void this.loadExam(active.exam, active.attempt);
          },
          { once: true }
        );
        document.getElementById('btn-recovery-discard')?.addEventListener(
          'click',
          async () => {
            banner.style.display = 'none';
            await localDB.clearActiveSession();
          },
          { once: true }
        );
      }
    } catch (err) {
      console.warn('[Recovery Check Warning]', err);
    }
  }

  public async loadExam(exam: Exam, recoveredAttempt?: ExamAttempt): Promise<void> {
    if (!exam || !exam.questions?.length) {
      themeManager.showToast('Đề thi không có câu hỏi hợp lệ.');
      return;
    }

    this.currentExam = exam;
    this.isReviewMode = false;
    lobbyView.hide();

    const recoveryBanner = document.getElementById('recovery-banner');
    if (recoveryBanner) recoveryBanner.style.display = 'none';

    const statsSection = document.getElementById('stats-section');
    if (statsSection) statsSection.style.display = this.currentMode === 'flashcard' ? 'none' : 'block';

    const paletteSection = document.getElementById('palette-section');
    if (paletteSection) paletteSection.style.display = this.currentMode === 'flashcard' ? 'none' : 'block';

    const fab = document.getElementById('btn-mobile-palette-toggle');
    if (fab) {
      fab.style.display = this.currentMode !== 'flashcard' ? 'inline-flex' : 'none';
    }

    const activeControls = document.getElementById('exam-active-controls');
    if (activeControls) activeControls.style.display = 'inline-flex';

    document.body.classList.add('quiz-active');
    await this.startStudySession(recoveredAttempt);
  }

  private async startStudySession(recoveredAttempt?: ExamAttempt): Promise<void> {
    if (!this.currentExam) return;

    const examContainer = document.getElementById('exam-container');
    const practiceContainer = document.getElementById('practice-container');
    const flashcardSection = document.getElementById('flashcard-section');

    if (examContainer) examContainer.style.display = this.currentMode === 'exam' ? 'block' : 'none';
    if (practiceContainer) practiceContainer.style.display = this.currentMode === 'practice' ? 'block' : 'none';
    if (flashcardSection) flashcardSection.style.display = this.currentMode === 'flashcard' ? 'block' : 'none';

    await examStateMachine.startSession(
      this.currentExam,
      this.currentMode,
      {
        onStateChange: () => {},
        onTimerTick: (timeRemaining, isWarning, isUnlimited) =>
          this.updateTimerDisplay(timeRemaining, isWarning, isUnlimited),
        onAnswerChange: (qIdx) => {
          this.updateQuestionPalette(qIdx);
        },
        onAutoSaved: () => {},
        onExamSubmitted: (attempt) => void this.handleExamSubmitted(attempt),
      },
      recoveredAttempt
    );

    if (this.currentMode === 'exam') {
      examView.init(this.currentExam, 'exam-container', {
        layoutMode: 'single',
        onQuestionChange: (idx) => this.highlightPaletteButton(idx),
      });
    } else if (this.currentMode === 'practice') {
      practiceView.init(this.currentExam, 'practice-container');
    } else if (this.currentMode === 'flashcard') {
      const { flashcardView } = await import('../features/study-modes/flashcard/flashcard-view');
      await flashcardView.init(this.currentExam, 'flashcard-deck-container');
    }

    this.renderQuestionPalette();
    this.syncQuestionPaletteAndCounters();
  }

  private highlightPaletteButton(idx: number): void {
    document.querySelectorAll('.palette-btn').forEach((b) => b.classList.remove('active-current'));
    document.getElementById(`palette-btn-${idx}`)?.classList.add('active-current');
  }

  private renderQuestionPalette(): void {
    const paletteGrid = document.getElementById('palette-grid');
    if (!paletteGrid || !this.currentExam) return;

    const attempt = examStateMachine.getAttempt() || this.lastSubmittedAttempt;
    const answers = attempt?.answers || {};
    const flagged = attempt?.flaggedQuestions || [];

    paletteGrid.innerHTML = this.currentExam.questions
      .map((q, idx) => {
        const isAnswered = (answers[idx]?.length ?? 0) > 0;
        const isFlagged = flagged.includes(idx);

        let stateClass = '';
        if (this.isReviewMode && attempt) {
          const correct = isQuestionCorrect(q, answers[idx], attempt.shortAnswers?.[idx]);
          if (correct) stateClass = 'correct';
          else if (isAnswered) stateClass = 'incorrect';
          else stateClass = 'unattempted';
        } else {
          if (isAnswered) stateClass = 'answered-exam';
          if (isFlagged) stateClass += ' flagged';
        }

        if (idx === 0) stateClass += ' active-current';

        return `
          <button type="button" class="palette-btn ${stateClass}" id="palette-btn-${idx}" data-idx="${idx}" title="Câu ${idx + 1}">
            ${idx + 1}
          </button>
        `;
      })
      .join('');

    paletteGrid.querySelectorAll('.palette-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-idx') || '0', 10);
        questionNavigator.setIndex(idx);
        this.highlightPaletteButton(idx);

        if (window.innerWidth <= 960) {
          this.closeMobilePaletteDrawer();
        }
      });
    });

    this.syncQuestionPaletteAndCounters();
  }

  private updateQuestionPalette(qIdx: number): void {
    const btn = document.getElementById(`palette-btn-${qIdx}`);
    const attempt = examStateMachine.getAttempt();
    if (btn && attempt) {
      const ans = attempt.answers[qIdx] || [];
      const isFlagged = attempt.flaggedQuestions.includes(qIdx);
      btn.classList.toggle('answered-exam', ans.length > 0);
      btn.classList.toggle('flagged', isFlagged);
    }
    this.syncQuestionPaletteAndCounters();
  }

  public syncQuestionPaletteAndCounters(): void {
    if (!this.currentExam) return;

    const attempt = examStateMachine.getAttempt() || this.lastSubmittedAttempt;
    const answers = attempt?.answers || {};
    const flagged = attempt?.flaggedQuestions || [];
    const total = this.currentExam.questions.length;

    const answeredCount = Object.keys(answers).filter((k) => (answers[Number(k)]?.length ?? 0) > 0).length;
    const flaggedCount = flagged.length;
    const unansweredCount = Math.max(0, total - answeredCount);
    const pct = total > 0 ? Math.round((answeredCount / total) * 100) : 0;

    let correctCount = 0;
    let wrongCount = 0;
    if (this.currentMode === 'practice' || this.isReviewMode) {
      this.currentExam.questions.forEach((q, idx) => {
        const sel = answers[idx] || [];
        if (sel.length === 0) return;
        if (isQuestionCorrect(q, sel, attempt?.shortAnswers?.[idx])) correctCount++;
        else wrongCount++;
      });
    }

    const setText = (id: string, val: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    setText('flt-all', `Tất cả (${total})`);
    setText('flt-unanswered', `Chưa làm (${unansweredCount})`);
    setText('flt-flagged', `Cắm cờ (${flaggedCount})`);

    const fltIncorrect = document.getElementById('flt-incorrect');
    if (fltIncorrect) {
      fltIncorrect.textContent = `Sai (${wrongCount})`;
      fltIncorrect.style.display = this.isReviewMode ? 'inline-block' : 'none';
    }

    setText('total-answered', String(answeredCount));
    setText('total-questions', String(total));
    setText('fab-answered-count', String(answeredCount));
    setText('fab-total-count', String(total));
    setText('correct-count', String(correctCount));
    setText('incorrect-count', String(wrongCount));
    setText('palette-completion-badge', `${pct}%`);

    const practiceStatWrap = document.getElementById('practice-live-stats');
    if (practiceStatWrap) {
      practiceStatWrap.style.display =
        this.currentMode === 'practice' || this.isReviewMode ? 'inline' : 'none';
    }

    const progressBar = document.getElementById('quiz-progress-bar');
    if (progressBar) progressBar.style.width = `${pct}%`;

    const progressCircle = document.getElementById('palette-progress-circle') as SVGCircleElement | null;
    if (progressCircle) {
      const offset = 81.68 - (81.68 * pct) / 100;
      progressCircle.style.strokeDashoffset = `${offset}`;
    }

    setText('matrix-count-answered', String(answeredCount));
    setText('matrix-count-unanswered', String(unansweredCount));
    setText('matrix-count-flagged', String(flaggedCount));

    const unWarn = document.getElementById('confirm-unanswered-warning');
    const unHighlight = document.getElementById('confirm-unanswered-highlight');
    if (unWarn && unHighlight) {
      unHighlight.textContent = String(unansweredCount);
      unWarn.style.display = unansweredCount > 0 ? 'block' : 'none';
    }
  }

  private updateTimerDisplay(seconds: number, isWarning: boolean, isUnlimited = false): void {
    const timerEl = document.getElementById('time-remaining');
    if (!timerEl) return;

    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    const formatted = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;

    if (isUnlimited) {
      timerEl.textContent = `∞ ${formatted}`;
      timerEl.classList.remove('timer-warning');
    } else {
      timerEl.textContent = formatted;
      timerEl.classList.toggle('timer-warning', isWarning);
    }
  }

  private async handleExamSubmitted(attempt: ExamAttempt): Promise<void> {
    this.lastSubmittedAttempt = attempt;
    if (!this.currentExam) return;

    const summary = analyticsService.generateReport(this.currentExam, attempt);
    const examRef = this.currentExam;

    renderResultsModal(summary, {
      onReview: () => {
        const modal = document.getElementById('summary-modal');
        if (modal) modal.style.display = 'none';
        this.enterReviewMode(examRef, attempt);
      },
      onRetryWrong: () => {
        const modal = document.getElementById('summary-modal');
        if (modal) modal.style.display = 'none';
        const retryExam = createWrongQuestionsRetryExam(examRef, attempt, true);
        if (retryExam) {
          this.currentMode = 'practice';
          themeManager.showToast(`🔄 Bắt đầu làm lại ${retryExam.questions.length} câu sai!`);
          void this.loadExam(retryExam);
        }
      },
      onRetryFlagged: () => {
        const modal = document.getElementById('summary-modal');
        if (modal) modal.style.display = 'none';
        const retryExam = createFlaggedQuestionsRetryExam(examRef, attempt);
        if (retryExam) {
          this.currentMode = 'practice';
          themeManager.showToast(`🚩 Bắt đầu ôn lại ${retryExam.questions.length} câu cắm cờ!`);
          void this.loadExam(retryExam);
        }
      },
      onNewQuiz: () => {
        const modal = document.getElementById('summary-modal');
        if (modal) modal.style.display = 'none';
        this.setIdleState();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      },
    });
  }

  private enterReviewMode(exam: Exam, attempt: ExamAttempt): void {
    this.currentExam = exam;
    this.lastSubmittedAttempt = attempt;
    this.isReviewMode = true;

    const examContainer = document.getElementById('exam-container');
    const practiceContainer = document.getElementById('practice-container');
    const flashcardSection = document.getElementById('flashcard-section');
    if (examContainer) examContainer.style.display = 'block';
    if (practiceContainer) practiceContainer.style.display = 'none';
    if (flashcardSection) flashcardSection.style.display = 'none';

    examView.renderReviewMode(attempt, 'exam-container', 'all', exam);
    this.renderQuestionPalette();
    this.syncQuestionPaletteAndCounters();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  private closeMobilePaletteDrawer(): void {
    document.getElementById('palette-section')?.classList.remove('mobile-drawer');
    const backdrop = document.getElementById('palette-drawer-backdrop');
    if (backdrop) backdrop.style.display = 'none';
    const btnClose = document.getElementById('btn-close-palette-drawer');
    if (btnClose) btnClose.style.display = 'none';
  }

  private async openHistoryModal(): Promise<void> {
    const modal = document.getElementById('history-modal');
    const body = document.getElementById('history-modal-body');
    if (!modal || !body) return;

    modal.style.display = 'flex';
    body.innerHTML = '<p class="history-loading">Đang tải lịch sử bài làm...</p>';

    let attempts: ExamAttempt[] = [];
    let wrongList: Awaited<ReturnType<typeof analyticsService.getWrongQuestions>> = [];
    try {
      [attempts, wrongList] = await Promise.all([
        analyticsService.getAttemptHistory(),
        analyticsService.getWrongQuestions(),
      ]);
    } catch (err) {
      console.warn('[History Modal Load Warning]', err);
      body.innerHTML = '<p class="history-empty">Không thể tải lịch sử bài làm từ bộ nhớ trình duyệt.</p>';
      return;
    }

    const wrongHtml =
      wrongList.length > 0
        ? `
          <div class="history-wrong-banner">
            <div>
              <strong>Sổ câu sai tích lũy (${wrongList.length} câu)</strong>
              <p>Tổng hợp các câu bạn đã trả lời sai từ những lần làm bài trước.</p>
            </div>
            <button type="button" class="btn-action btn-primary btn-sm" id="btn-history-retry-all-wrong">
              🔄 Ôn lại ngay (${wrongList.length} câu)
            </button>
          </div>
        `
        : '';

    const rowsHtml =
      attempts.length === 0
        ? '<p class="history-empty">Chưa có lịch sử làm bài nào trong trình duyệt này.</p>'
        : `
          <div class="history-table-wrap">
            <table class="history-table">
              <thead>
                <tr>
                  <th>Đề thi</th>
                  <th>Chế độ</th>
                  <th>Điểm FE</th>
                  <th>Kết quả</th>
                  <th>Thời gian</th>
                </tr>
              </thead>
              <tbody>
                ${attempts
                  .slice(0, 30)
                  .map((att) => {
                    const rawScore10 =
                      typeof att.score10 === 'number'
                        ? att.score10
                        : typeof att.score === 'number'
                          ? att.totalScore === 10
                            ? att.score
                            : Math.round((att.score / (att.totalScore || 100)) * 1000) / 100
                          : 0;
                    const score10 = Number.isFinite(rawScore10) ? rawScore10 : 0;
                    const passed = score10 >= FE_PASS_THRESHOLD;
                    const dt = new Date(att.submittedAt || att.startedAt).toLocaleString('vi-VN', {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    return `
                      <tr>
                        <td><strong>${escapeHtml(att.examTitle)}</strong></td>
                        <td>${att.mode === 'exam' ? 'EOS Mode' : att.mode === 'practice' ? 'Practice' : 'Flashcard'}</td>
                        <td><strong>${score10.toFixed(2)}/10</strong></td>
                        <td><span class="lib-score-badge ${passed ? 'score-pass' : 'score-fail'}">${passed ? 'PASS' : 'FAIL'}</span></td>
                        <td>${dt}</td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        `;

    body.innerHTML = `${wrongHtml}${rowsHtml}`;

    body.querySelector('#btn-history-retry-all-wrong')?.addEventListener('click', () => {
      modal.style.display = 'none';
      const retryExam = analyticsService.createRetryExamFromHistory(wrongList);
      if (retryExam) {
        this.currentMode = 'practice';
        void this.loadExam(retryExam);
      }
    });
  }

  private bindGlobalEventListeners(): void {
    if (this.globalListenersBound) return;
    this.globalListenersBound = true;

    // 1. Exam Setup Modal Controls
    document.querySelectorAll('.setup-mode-card').forEach((card) => {
      card.addEventListener('click', () => {
        document.querySelectorAll('.setup-mode-card').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        this.setupSelectedMode = (card.getAttribute('data-mode') || 'exam') as StudyMode;
        const durationSection = document.getElementById('setup-duration-section');
        if (durationSection) {
          durationSection.style.display = this.setupSelectedMode === 'exam' ? 'block' : 'none';
        }
      });
    });

    // Slice Mode Tabs: all | random | range
    document.querySelectorAll('.slice-mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.slice-mode-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        this.setupSelectionMode = (tab.getAttribute('data-slice') || 'all') as ExamSelectionMode;
        const randomPane = document.getElementById('setup-random-pane');
        const rangePane = document.getElementById('setup-range-pane');
        if (randomPane) randomPane.style.display = this.setupSelectionMode === 'random' ? 'block' : 'none';
        if (rangePane) rangePane.style.display = this.setupSelectionMode === 'range' ? 'block' : 'none';
      });
    });

    // Random Count quick chips (30, 50, 60)
    document.querySelectorAll<HTMLButtonElement>('.random-count-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = parseInt(chip.getAttribute('data-count') || '50', 10);
        const total = this.pendingExam?.questions.length ?? val;
        const clamped = Math.min(val, total);
        this.setupRandomCount = clamped;
        const input = document.getElementById('setup-random-count') as HTMLInputElement | null;
        if (input) input.value = String(clamped);
        document.querySelectorAll('.random-count-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
      });
    });

    document.querySelectorAll('.duration-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('.duration-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        this.setupSelectedDuration = parseInt(chip.getAttribute('data-mins') || '60', 10);
      });
    });

    const closeSetup = () => {
      const m = document.getElementById('exam-setup-modal');
      if (m) m.style.display = 'none';
    };
    document.getElementById('btn-close-setup-modal')?.addEventListener('click', closeSetup);
    document.getElementById('btn-cancel-setup')?.addEventListener('click', closeSetup);
    document.getElementById('exam-setup-modal')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeSetup();
    });

    document.getElementById('btn-start-exam-session')?.addEventListener('click', () => {
      closeSetup();
      if (!this.pendingExam) return;

      this.currentMode = this.setupSelectedMode;
      const shuffleQuestions =
        (document.getElementById('setup-shuffle-questions') as HTMLInputElement | null)?.checked ?? false;
      const shuffleOptions =
        (document.getElementById('setup-shuffle-options') as HTMLInputElement | null)?.checked ?? false;
      const randomCountInput = parseInt(
        (document.getElementById('setup-random-count') as HTMLInputElement | null)?.value ||
          String(this.setupRandomCount),
        10
      );
      const rangeStartInput = parseInt(
        (document.getElementById('setup-range-start') as HTMLInputElement | null)?.value || '1',
        10
      );
      const rangeEndInput = parseInt(
        (document.getElementById('setup-range-end') as HTMLInputElement | null)?.value ||
          String(this.pendingExam.questions.length),
        10
      );

      const sliceConfig: ExamSliceConfig = {
        selectionMode: this.setupSelectionMode,
        randomCount: isNaN(randomCountInput) ? this.pendingExam.questions.length : randomCountInput,
        rangeStart: isNaN(rangeStartInput) ? 1 : rangeStartInput,
        rangeEnd: isNaN(rangeEndInput) ? this.pendingExam.questions.length : rangeEndInput,
        shuffleQuestions,
        shuffleOptions,
      };

      const prepared = sliceOrSampleExam(this.pendingExam, sliceConfig);
      prepared.durationMinutes = this.currentMode === 'exam' ? this.setupSelectedDuration : 0;
      void this.loadExam(prepared);
    });

    // 2. Palette Filters
    const filterPalette = (filterType: 'all' | 'unanswered' | 'flagged' | 'incorrect') => {
      document.querySelectorAll('.filter-chip').forEach((c) => c.classList.remove('active'));
      document.getElementById(`flt-${filterType}`)?.classList.add('active');

      const attempt = examStateMachine.getAttempt() || this.lastSubmittedAttempt;
      const answers = attempt?.answers || {};
      const flagged = attempt?.flaggedQuestions || [];

      document.querySelectorAll<HTMLElement>('.palette-btn').forEach((btn) => {
        const idx = parseInt(btn.getAttribute('data-idx') || '0', 10);
        const hasAns = (answers[idx]?.length ?? 0) > 0;
        const isFlag = flagged.includes(idx);

        let visible = true;
        if (filterType === 'unanswered') visible = !hasAns;
        else if (filterType === 'flagged') visible = isFlag;
        else if (filterType === 'incorrect' && this.currentExam?.questions[idx]) {
          visible = !isQuestionCorrect(
            this.currentExam.questions[idx]!,
            answers[idx],
            attempt?.shortAnswers?.[idx]
          );
        }
        btn.style.display = visible ? 'inline-flex' : 'none';
      });
    };

    document.getElementById('flt-all')?.addEventListener('click', () => filterPalette('all'));
    document.getElementById('flt-unanswered')?.addEventListener('click', () => filterPalette('unanswered'));
    document.getElementById('flt-flagged')?.addEventListener('click', () => filterPalette('flagged'));
    document.getElementById('flt-incorrect')?.addEventListener('click', () => filterPalette('incorrect'));

    // 3. EOS Finish Confirmation Modal (Checkbox guard: "I want to finish the exam")
    const eosCheckbox = document.getElementById('eos-finish-confirm-checkbox') as HTMLInputElement | null;
    const btnProceedSubmit = document.getElementById('btn-proceed-submit') as HTMLButtonElement | null;

    const syncFinishCheckbox = () => {
      if (btnProceedSubmit && eosCheckbox) {
        btnProceedSubmit.disabled = !eosCheckbox.checked;
      }
    };

    eosCheckbox?.addEventListener('change', syncFinishCheckbox);

    const openFinishConfirmModal = () => {
      this.syncQuestionPaletteAndCounters();
      const modal = document.getElementById('submit-confirm-modal');
      if (modal) {
        if (eosCheckbox) eosCheckbox.checked = false;
        syncFinishCheckbox();
        modal.style.display = 'flex';
      } else {
        void doSubmitExam();
      }
    };

    const doSubmitExam = async () => {
      const modal = document.getElementById('submit-confirm-modal');
      if (modal) modal.style.display = 'none';
      if (this.isSubmittingExam) return;
      this.isSubmittingExam = true;
      try {
        await examStateMachine.submit();
      } finally {
        this.isSubmittingExam = false;
      }
    };

    document.getElementById('finish-btn')?.addEventListener('click', openFinishConfirmModal);
    document.getElementById('txt-btn-submit-aside')?.addEventListener('click', openFinishConfirmModal);
    document.getElementById('btn-cancel-submit')?.addEventListener('click', () => {
      const m = document.getElementById('submit-confirm-modal');
      if (m) m.style.display = 'none';
    });
    btnProceedSubmit?.addEventListener('click', () => {
      if (eosCheckbox && !eosCheckbox.checked) return;
      void doSubmitExam();
    });

    // 4. Return to Lobby / Reset
    document.getElementById('btn-reset')?.addEventListener('click', () => {
      const ok = window.confirm('Kết thúc phiên hiện tại và quay về thư viện đề thi?');
      if (ok) {
        this.setIdleState();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    // 5. Mobile Palette Drawer
    const fab = document.getElementById('btn-mobile-palette-toggle');
    const paletteSection = document.getElementById('palette-section');
    const backdrop = document.getElementById('palette-drawer-backdrop');
    const btnCloseDrawer = document.getElementById('btn-close-palette-drawer');

    fab?.addEventListener('click', () => {
      paletteSection?.classList.add('mobile-drawer');
      if (backdrop) backdrop.style.display = 'block';
      if (btnCloseDrawer) btnCloseDrawer.style.display = 'inline-flex';
    });
    backdrop?.addEventListener('click', () => this.closeMobilePaletteDrawer());
    btnCloseDrawer?.addEventListener('click', () => this.closeMobilePaletteDrawer());

    // 6. History & Local Backup Modal
    document.getElementById('btn-open-history')?.addEventListener('click', () => void this.openHistoryModal());
    document.getElementById('btn-close-history')?.addEventListener('click', () => {
      const m = document.getElementById('history-modal');
      if (m) m.style.display = 'none';
    });
    document.getElementById('history-modal')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) (e.currentTarget as HTMLElement).style.display = 'none';
    });

    document.getElementById('btn-backup-export')?.addEventListener('click', async () => {
      try {
        const json = await localDB.exportBackup();
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        try {
          const a = document.createElement('a');
          a.href = url;
          a.download = `OmniQuiz_FE_Backup_${new Date().toISOString().slice(0, 10)}.json`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        } finally {
          URL.revokeObjectURL(url);
        }
        themeManager.showToast('⬇ Đã xuất toàn bộ dữ liệu thư viện (JSON)');
      } catch (err) {
        console.warn('[Backup Export Warning]', err);
        themeManager.showToast('Không thể xuất file sao lưu lúc này.');
      }
    });

    const backupInput = document.getElementById('backup-import-input') as HTMLInputElement | null;
    backupInput?.addEventListener('change', async () => {
      const file = backupInput.files?.[0];
      if (!file) return;
      try {
        if (file.size === 0) {
          themeManager.showToast('File JSON backup rỗng (0 byte).');
          return;
        }
        const text = await file.text();
        const res = await localDB.importBackup(text);
        if (res.success) {
          themeManager.showToast(`✓ Đã khôi phục ${res.count} mục dữ liệu!`);
          await lobbyView.renderLibrary();
        } else {
          themeManager.showToast('File JSON backup không hợp lệ hoặc không có dữ liệu hợp lệ.');
        }
      } catch (err) {
        console.warn('[Backup Import Warning]', err);
        themeManager.showToast('Không thể đọc file JSON backup.');
      } finally {
        backupInput.value = '';
      }
    });

    // 7. Results Modal close & Shortcuts Modal
    const closeSummary = () => {
      const m = document.getElementById('summary-modal');
      if (m) m.style.display = 'none';
    };
    document.getElementById('btn-close-summary-modal')?.addEventListener('click', closeSummary);
    document.getElementById('summary-modal')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeSummary();
    });

    const toggleShortcuts = (force?: boolean) => {
      const m = document.getElementById('shortcuts-modal');
      if (!m) return;
      const next = force !== undefined ? force : m.style.display !== 'flex';
      m.style.display = next ? 'flex' : 'none';
    };
    document.getElementById('btn-open-shortcuts')?.addEventListener('click', () => toggleShortcuts(true));
    document.getElementById('btn-close-shortcuts-modal')?.addEventListener('click', () => toggleShortcuts(false));
    document.getElementById('shortcuts-modal')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) toggleShortcuts(false);
    });

    document.addEventListener('keydown', (e) => {
      const activeEl = document.activeElement;
      const isTyping =
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.getAttribute('contenteditable') === 'true');

      if (e.key === '?' && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleShortcuts();
        return;
      }

      if (e.key === 'Escape') {
        closeSummary();
        closeSetup();
        this.closeMobilePaletteDrawer();
        toggleShortcuts(false);
        ['submit-confirm-modal', 'history-modal', 'paste-quiz-modal', 'quick-key-modal'].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.style.display = 'none';
        });
        this.smartReviewMod?.close();
        this.questionStudioMod?.close();
      }
    });
  }

  public setupNetworkMonitoring(): void {
    const badge = document.getElementById('offline-indicator-badge');
    const textEl = document.getElementById('offline-indicator-text');
    if (!badge || !textEl) return;

    const update = (isOnline: boolean) => {
      if (!isOnline) {
        badge.classList.add('is-offline');
        badge.style.display = 'inline-flex';
        textEl.textContent = 'Offline Mode — Hoạt động cục bộ';
      } else {
        badge.classList.remove('is-offline');
        badge.style.display = 'none';
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('offline', () => update(false));
      window.addEventListener('online', () => update(true));
      if (typeof navigator !== 'undefined' && !navigator.onLine) update(false);
    }
  }
}

declare global {
  interface Window {
    OmniQuizAppInstance?: OmniQuizApp;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    const app = new OmniQuizApp();
    app.bootstrap().catch((err: unknown) => console.error('[Bootstrap Error]', err));
    window.OmniQuizAppInstance = app;
  });
}
