/**
 * src/features/exam-engine/exam-state-machine.ts - Exam State Machine & Auto-Save
 * Governs active exam state, timer ticks, auto-save to Dexie every 2s, and grading logic.
 */

import type { Exam, ExamAttempt, ExamViolation, StudyMode, Question } from '../../shared/types';
import { localDB } from '../../shared/db/dexie-db';
import { offlineSyncQueue } from '../../shared/db/offline-queue';
import { scoreGdpt2018Question } from './gdpt-scoring';

export type ExamState =
  | 'IDLE'
  | 'CONFIGURING'
  | 'RUNNING'
  | 'PAUSED'
  | 'PAUSED_VIOLATION'
  | 'SUBMITTED'
  | 'DISQUALIFIED';

export interface ExamStateCallbacks {
  onStateChange: (state: ExamState) => void;
  onTimerTick: (timeRemaining: number, isWarning: boolean, isUnlimited?: boolean) => void;
  onAnswerChange: (questionIndex: number, selectedOptions: number[]) => void;
  onAutoSaved: (timestamp: number) => void;
  onExamSubmitted: (attempt: ExamAttempt) => void;
}

export class ExamStateMachine {
  private state: ExamState = 'IDLE';
  private currentExam: Exam | null = null;
  private currentAttempt: ExamAttempt | null = null;
  private callbacks: ExamStateCallbacks | null = null;

  private timerInterval: ReturnType<typeof setInterval> | number = 0;
  private autoSaveInterval: ReturnType<typeof setInterval> | number = 0;
  private questionStartTime: number = Date.now();
  private currentQuestionIndex: number = -1;
  private targetEndWallTime: number = 0;
  private lastReportedSeconds: number = -1;
  private submitPromise: Promise<ExamAttempt | null> | null = null;

  constructor() {}

  public getState(): ExamState {
    return this.state;
  }

  public isIdle(): boolean {
    return this.state === 'IDLE';
  }

  public isConfiguring(): boolean {
    return this.state === 'CONFIGURING';
  }

  public isRunning(): boolean {
    return this.state === 'RUNNING';
  }

  public isPaused(): boolean {
    return this.state === 'PAUSED' || this.state === 'PAUSED_VIOLATION';
  }

  public isSubmitted(): boolean {
    return this.state === 'SUBMITTED';
  }

  public isDisqualified(): boolean {
    return this.state === 'DISQUALIFIED';
  }

  public getAttempt(): ExamAttempt | null {
    return this.currentAttempt ? structuredClone(this.currentAttempt) : null;
  }

  public getExam(): Exam | null {
    return this.currentExam;
  }

  /**
   * Reset state machine to idle / unloaded state
   */
  public reset(): void {
    this.stopIntervals();
    this.state = 'IDLE';
    this.currentExam = null;
    this.currentAttempt = null;
    this.currentQuestionIndex = -1;
    this.targetEndWallTime = 0;
    this.lastReportedSeconds = -1;
    this.submitPromise = null;
    this.callbacks?.onStateChange(this.state);
  }

  /**
   * Transition to configuring state
   */
  public configure(exam: Exam): void {
    this.currentExam = exam;
    this.state = 'CONFIGURING';
    this.callbacks?.onStateChange(this.state);
  }

  /**
   * Start a new or recovered exam session
   */
  public async startSession(
    exam: Exam,
    mode: StudyMode,
    callbacks: ExamStateCallbacks,
    recoveredAttempt?: ExamAttempt
  ): Promise<void> {
    this.stopIntervals();

    if (!Number.isFinite(exam.durationMinutes) || exam.durationMinutes < 0) {
      throw new Error(
        `Invalid exam durationMinutes: ${String(exam.durationMinutes)}. Expected a finite number >= 0 (0 for unlimited).`
      );
    }

    this.currentExam = exam;
    this.callbacks = callbacks;
    this.currentQuestionIndex = 0;
    this.questionStartTime = Date.now();
    this.targetEndWallTime = 0;
    this.lastReportedSeconds = -1;
    this.submitPromise = null;

    const isUnlimitedExam = exam.durationMinutes === 0;
    const durationSeconds = isUnlimitedExam ? 0 : Math.round(exam.durationMinutes * 60);

    const canRecover =
      Boolean(recoveredAttempt) &&
      !recoveredAttempt!.isCompleted &&
      recoveredAttempt!.examId === exam.id;

    if (canRecover && recoveredAttempt) {
      this.currentAttempt = structuredClone(recoveredAttempt);
      const isUnlimitedAttempt = (this.currentAttempt.totalDurationSeconds ?? durationSeconds) <= 0;
      if (!isUnlimitedAttempt && this.currentAttempt.timeRemainingSeconds <= 0) {
        this.currentAttempt.timeRemainingSeconds = 0;
        await this.submit();
        return;
      }
    } else {
      this.currentAttempt = {
        id: `attempt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        examId: exam.id,
        examTitle: exam.title,
        mode,
        startedAt: Date.now(),
        timeRemainingSeconds: durationSeconds,
        totalDurationSeconds: durationSeconds,
        answers: {},
        flaggedQuestions: [],
        eliminatedOptions: {},
        violations: [],
        isCompleted: false,
        timeSpentPerQuestion: {},
      };
    }

    this.state = 'RUNNING';
    this.callbacks.onStateChange(this.state);

    this.startTimer();
    this.startAutoSave();
  }

  private hasWallClockExpired(): boolean {
    if (this.targetEndWallTime > 0 && Date.now() >= this.targetEndWallTime) {
      this.stopIntervals();
      void this.submit();
      return true;
    }
    return false;
  }

  /**
   * Select or toggle answer option for a question
   */
  public selectAnswer(questionIndex: number, optionIndex: number): void {
    if (!this.isRunning() || !this.currentAttempt || !this.currentExam) return;
    if (this.hasWallClockExpired()) return;

    const question = this.currentExam.questions[questionIndex];
    if (!question) return;

    const currentAnswers = this.currentAttempt.answers[questionIndex] || [];

    let newAnswers: number[];
    if (question.type === 'multiple') {
      if (currentAnswers.includes(optionIndex)) {
        newAnswers = currentAnswers.filter((idx) => idx !== optionIndex);
      } else {
        newAnswers = [...currentAnswers, optionIndex].sort();
      }
    } else {
      // Single choice
      newAnswers = [optionIndex];
    }

    this.currentAttempt.answers[questionIndex] = newAnswers;
    this.recordTimeSpent(questionIndex);

    this.callbacks?.onAnswerChange(questionIndex, newAnswers);
    this.saveToDexie();
  }

  /**
   * Set answer for GDPT 2018 True/False 4-sub-item question (a, b, c, d)
   */
  public setTrueFalseAnswer(
    questionIndex: number,
    subKey: 'a' | 'b' | 'c' | 'd',
    value: boolean
  ): void {
    if (!this.isRunning() || !this.currentAttempt || !this.currentExam) return;
    if (this.hasWallClockExpired()) return;
    if (!this.currentAttempt.trueFalseAnswers) {
      this.currentAttempt.trueFalseAnswers = {};
    }
    const current = this.currentAttempt.trueFalseAnswers[questionIndex] || {
      a: null,
      b: null,
      c: null,
      d: null,
    };
    current[subKey] = value;
    this.currentAttempt.trueFalseAnswers[questionIndex] = current;
    // Also mark answers[questionIndex] non-empty for palette/progress tracking
    const hasAny = Object.values(current).some((v) => v !== null);
    this.currentAttempt.answers[questionIndex] = hasAny ? [0] : [];
    this.recordTimeSpent(questionIndex);
    this.callbacks?.onAnswerChange(questionIndex, this.currentAttempt.answers[questionIndex]);
    this.saveToDexie();
  }

  /**
   * Set answer for GDPT 2018 Short Answer question
   */
  public setShortAnswer(questionIndex: number, value: string): void {
    if (!this.isRunning() || !this.currentAttempt || !this.currentExam) return;
    if (this.hasWallClockExpired()) return;
    if (!this.currentAttempt.shortAnswers) {
      this.currentAttempt.shortAnswers = {};
    }
    const trimmed = value.trim();
    this.currentAttempt.shortAnswers[questionIndex] = value;
    this.currentAttempt.answers[questionIndex] = trimmed.length > 0 ? [0] : [];
    this.recordTimeSpent(questionIndex);
    this.callbacks?.onAnswerChange(questionIndex, this.currentAttempt.answers[questionIndex]);
    this.saveToDexie();
  }

  /**
   * Toggle question flagged bookmark
   */
  public toggleFlag(questionIndex: number): boolean {
    if (!this.currentAttempt) return false;
    const flags = this.currentAttempt.flaggedQuestions;
    const exists = flags.includes(questionIndex);

    if (exists) {
      this.currentAttempt.flaggedQuestions = flags.filter((i) => i !== questionIndex);
    } else {
      this.currentAttempt.flaggedQuestions = [...flags, questionIndex];
    }

    this.saveToDexie();
    this.callbacks?.onAnswerChange(questionIndex, this.currentAttempt.answers[questionIndex] || []);
    return !exists;
  }

  /**
   * Toggle elimination of an option (Practice Mode Strikethrough Tool)
   */
  public toggleEliminateOption(questionIndex: number, optionIndex: number): boolean {
    if (!this.currentAttempt) return false;
    const eliminated = this.currentAttempt.eliminatedOptions[questionIndex] || [];
    const isEliminated = eliminated.includes(optionIndex);

    let updated: number[];
    if (isEliminated) {
      updated = eliminated.filter((i) => i !== optionIndex);
    } else {
      updated = [...eliminated, optionIndex];
    }

    this.currentAttempt.eliminatedOptions[questionIndex] = updated;
    this.saveToDexie();
    return !isEliminated;
  }

  /**
   * Switch current viewing question (tracks time spent)
   */
  public setCurrentQuestionIndex(newIndex: number): void {
    if (this.currentQuestionIndex !== newIndex) {
      this.recordTimeSpent(this.currentQuestionIndex);
      this.currentQuestionIndex = newIndex;
      this.questionStartTime = Date.now();
    }
  }

  /**
   * Pause exam (optionally for proctoring violation)
   */
  public pause(isViolation = false): void {
    if (this.isRunning()) {
      this.state = isViolation ? 'PAUSED_VIOLATION' : 'PAUSED';
      this.recordTimeSpent(this.currentQuestionIndex);
      clearInterval(this.timerInterval);
      if (this.currentAttempt && this.targetEndWallTime > 0) {
        const remainingMs = Math.max(0, this.targetEndWallTime - Date.now());
        this.currentAttempt.timeRemainingSeconds = Math.ceil(remainingMs / 1000);
      }
      this.callbacks?.onStateChange(this.state);
    }
  }

  /**
   * Resume exam
   */
  public resume(): void {
    if (this.isPaused()) {
      this.state = 'RUNNING';
      this.questionStartTime = Date.now();
      this.startTimer();
      this.callbacks?.onStateChange(this.state);
    }
  }

  /**
   * Record a proctoring violation into the active attempt and persist to Dexie checkpoint.
   */
  public recordViolation(violation: ExamViolation): void {
    if (!this.currentAttempt || this.currentAttempt.isCompleted) return;
    const exists = this.currentAttempt.violations.some((v) => v.id === violation.id);
    if (!exists) {
      this.currentAttempt.violations.push({ ...violation });
      void this.saveToDexie();
    }
  }

  /**
   * Disqualify candidate due to excessive violations.
   * Idempotent: persists attempt to Dexie (clearing active checkpoint) and queues cloud sync.
   */
  public disqualify(): void {
    if (this.isSubmitted() || this.isDisqualified()) return;
    this.state = 'DISQUALIFIED';
    this.stopIntervals();
    this.recordTimeSpent(this.currentQuestionIndex);
    this.calculateFinalGrading();
    this.callbacks?.onStateChange(this.state);
    if (this.currentAttempt) {
      const snapshot = structuredClone(this.currentAttempt);
      void Promise.resolve(localDB.saveAttempt(snapshot))
        .catch((err) => console.warn('[Disqualify Save Warning]:', err))
        .then(() => offlineSyncQueue.syncAttemptWithOutbox(snapshot))
        .catch((err) => console.warn('[Disqualify Sync Warning]:', err));
      this.callbacks?.onExamSubmitted(this.currentAttempt);
    }
  }

  /**
   * Submit exam legitimately.
   * Single-flight & idempotent: concurrent timer expiry, wall-clock guard, or double-click
   * coalesce into a single grading, Dexie save, Outbox sync, and onExamSubmitted callback.
   */
  public async submit(): Promise<ExamAttempt | null> {
    if (this.submitPromise) {
      return this.submitPromise;
    }
    if (!this.currentAttempt || !this.currentExam) return null;
    if (this.isSubmitted() || this.isDisqualified()) {
      return this.getAttempt();
    }

    const work = this.executeSubmit().finally(() => {
      this.submitPromise = null;
    });
    this.submitPromise = work;
    return work;
  }

  private async executeSubmit(): Promise<ExamAttempt | null> {
    if (!this.currentAttempt || !this.currentExam) return null;
    this.stopIntervals();
    this.recordTimeSpent(this.currentQuestionIndex);

    this.state = 'SUBMITTED';
    this.calculateFinalGrading();

    const finalized = this.currentAttempt;

    // Persist final attempt durably to Dexie (also clears activeSession) & sync via Outbox
    try {
      await localDB.saveAttempt(finalized);
    } catch (err) {
      console.warn('[Submit LocalDB Save Warning]:', err);
    }

    try {
      await offlineSyncQueue.syncAttemptWithOutbox(finalized);
    } catch (err) {
      console.warn('[Submit Cloud Outbox Warning]:', err);
    }

    this.callbacks?.onStateChange(this.state);
    this.callbacks?.onExamSubmitted(finalized);

    return finalized;
  }

  /**
   * Automatically grades and submits an expired session recovered from Dexie checkpoint.
   */
  public async recoverExpiredSession(
    exam: Exam,
    attempt: ExamAttempt,
    callbacks?: ExamStateCallbacks
  ): Promise<ExamAttempt> {
    this.stopIntervals();
    this.submitPromise = null;
    this.currentExam = exam;
    this.currentAttempt = structuredClone(attempt);
    if (callbacks) {
      this.callbacks = callbacks;
    }

    this.currentAttempt.timeRemainingSeconds = 0;
    this.state = 'SUBMITTED';
    this.calculateFinalGrading();

    const finalized = this.currentAttempt;

    // Persist final attempt to Dexie & Outbox, and ensure active session checkpoint is cleared
    try {
      await localDB.saveAttempt(finalized);
    } catch (err) {
      console.warn('[Recovery LocalDB Save Warning]:', err);
    }

    try {
      await offlineSyncQueue.syncAttemptWithOutbox(finalized);
    } catch (err) {
      console.warn('[Recovery Cloud Outbox Warning]:', err);
    }

    try {
      await localDB.clearActiveSession();
    } catch (err) {
      console.warn('[Recovery Clear ActiveSession Warning]:', err);
    }

    this.callbacks?.onStateChange(this.state);
    this.callbacks?.onExamSubmitted(finalized);

    return finalized;
  }

  private startTimer(): void {
    clearInterval(this.timerInterval);
    if (!this.currentAttempt) return;

    const isUnlimited = (this.currentAttempt.totalDurationSeconds ?? 0) <= 0;

    // Unlimited time mode: count up elapsed seconds, never auto-submit
    if (isUnlimited) {
      this.targetEndWallTime = 0;
      this.lastReportedSeconds = -1;
      this.timerInterval = setInterval(() => {
        if (!this.currentAttempt) return;
        const now = Date.now();
        const elapsedSeconds = Math.max(0, Math.floor((now - this.currentAttempt.startedAt) / 1000));
        this.currentAttempt.timeRemainingSeconds = 0;

        if (elapsedSeconds !== this.lastReportedSeconds) {
          this.lastReportedSeconds = elapsedSeconds;
          this.callbacks?.onTimerTick(elapsedSeconds, false, true);
        }
      }, 250);
      return;
    }

    this.targetEndWallTime = Date.now() + this.currentAttempt.timeRemainingSeconds * 1000;
    this.lastReportedSeconds = this.currentAttempt.timeRemainingSeconds;

    // Fast polling (250ms) using Delta wall-clock calculation to prevent timer drift
    this.timerInterval = setInterval(() => {
      if (!this.currentAttempt) return;

      const now = Date.now();
      const remainingMs = Math.max(0, this.targetEndWallTime - now);
      const remainingSeconds = Math.ceil(remainingMs / 1000);

      this.currentAttempt.timeRemainingSeconds = remainingSeconds;

      if (remainingSeconds !== this.lastReportedSeconds) {
        this.lastReportedSeconds = remainingSeconds;
        const isWarning = remainingSeconds <= 300; // < 5 mins warning
        this.callbacks?.onTimerTick(remainingSeconds, isWarning);
      }

      if (now >= this.targetEndWallTime || remainingSeconds <= 0) {
        this.stopIntervals();
        this.submit();
      }
    }, 250);
  }

  private startAutoSave(): void {
    clearInterval(this.autoSaveInterval);
    this.autoSaveInterval = setInterval(() => {
      this.saveToDexie();
    }, 2000); // 2-second crash-recovery checkpoint
  }

  private async saveToDexie(): Promise<void> {
    if (!this.currentAttempt || !this.currentExam || this.isSubmitted()) return;
    try {
      await localDB.saveActiveSession(this.currentAttempt, this.currentExam);
      this.callbacks?.onAutoSaved(Date.now());
    } catch (err) {
      console.warn('[Auto-Save Checkpoint Warning]:', err);
    }
  }

  private recordTimeSpent(qIndex: number): void {
    if (!this.currentAttempt || qIndex < 0) return;
    const now = Date.now();
    const elapsedSeconds = Math.round((now - this.questionStartTime) / 1000);
    const prev = this.currentAttempt.timeSpentPerQuestion[qIndex] || 0;
    this.currentAttempt.timeSpentPerQuestion[qIndex] = prev + Math.max(0, elapsedSeconds);
    this.questionStartTime = now;
  }

  private calculateFinalGrading(): void {
    if (!this.currentAttempt || !this.currentExam) return;

    let correctCount = 0;
    let earnedPoints = 0;
    let maxPoints = 0;
    const totalQ = this.currentExam.questions.length;

    this.currentExam.questions.forEach((q: Question, idx: number) => {
      let userAnswer: unknown;
      if (q.type === 'true_false' || q.type === 'true_false_group') {
        userAnswer = this.currentAttempt!.trueFalseAnswers?.[idx];
      } else if (q.type === 'short_answer' || q.type === 'fill_in') {
        userAnswer = this.currentAttempt!.shortAnswers?.[idx] ?? '';
      } else {
        userAnswer = this.currentAttempt!.answers[idx] || [];
      }

      const graded = scoreGdpt2018Question(q, userAnswer);
      earnedPoints += graded.earnedPoints;
      maxPoints += graded.maxPoints;
      if (graded.isFullyCorrect) correctCount++;
    });

    const accuracy = totalQ > 0 ? Math.round((correctCount / totalQ) * 100) : 0;
    const score = maxPoints > 0 ? Math.round((earnedPoints / maxPoints) * 100) : 0;

    this.currentAttempt.isCompleted = true;
    this.currentAttempt.submittedAt = Date.now();
    this.currentAttempt.score = score;
    this.currentAttempt.totalScore = 100;
    this.currentAttempt.accuracy = accuracy;
  }

  private stopIntervals(): void {
    clearInterval(this.timerInterval);
    clearInterval(this.autoSaveInterval);
  }
}

export const examStateMachine = new ExamStateMachine();
