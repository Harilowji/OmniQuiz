/**
 * src/features/exam-engine/exam-state-machine.ts
 * Local-First Exam State Machine with Wall-Clock Delta Timer, 2s Dexie Auto-Save, and Strict FE Grading.
 */

import type { Exam, ExamAttempt, StudyMode } from '../../shared/types';
import { localDB } from '../../shared/db/dexie-db';
import {
  analyticsService,
  computeFeScore10,
  FE_PASS_THRESHOLD,
  isQuestionAnswered,
  isQuestionCorrect,
} from '../analytics/analytics-service';

export type ExamState = 'IDLE' | 'CONFIGURING' | 'RUNNING' | 'PAUSED' | 'SUBMITTED';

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
    return this.state === 'PAUSED';
  }

  public isSubmitted(): boolean {
    return this.state === 'SUBMITTED';
  }

  public getAttempt(): ExamAttempt | null {
    return this.currentAttempt ? structuredClone(this.currentAttempt) : null;
  }

  public getExam(): Exam | null {
    return this.currentExam;
  }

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

  public configure(exam: Exam): void {
    this.currentExam = exam;
    this.state = 'CONFIGURING';
    this.callbacks?.onStateChange(this.state);
  }

  public async startSession(
    exam: Exam,
    mode: StudyMode,
    callbacks: ExamStateCallbacks,
    recoveredAttempt?: ExamAttempt
  ): Promise<void> {
    this.stopIntervals();

    if (!Array.isArray(exam.questions) || exam.questions.length === 0) {
      throw new Error('Đề thi chưa có câu hỏi hợp lệ để bắt đầu phiên làm bài.');
    }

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

    const isUnlimitedExam = mode !== 'exam' || exam.durationMinutes === 0;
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

  public selectAnswer(questionIndex: number, optionIndex: number): void {
    if (!this.isRunning() || !this.currentAttempt || !this.currentExam) return;
    if (this.hasWallClockExpired()) return;

    const question = this.currentExam.questions[questionIndex];
    if (!question) return;
    if (optionIndex < 0 || optionIndex >= question.options.length) return;

    const currentAnswers = this.currentAttempt.answers[questionIndex] || [];
    const correctLen = Array.isArray(question.correctAnswer) ? question.correctAnswer.length : 0;
    const isMulti = question.type === 'multiple' || (question.expectedAnswerCount ?? 1) > 1 || correctLen > 1;

    let newAnswers: number[];
    if (isMulti) {
      if (currentAnswers.includes(optionIndex)) {
        newAnswers = currentAnswers.filter((idx) => idx !== optionIndex);
      } else {
        newAnswers = [...currentAnswers, optionIndex].sort((a, b) => a - b);
      }
    } else {
      newAnswers = [optionIndex];
    }

    this.currentAttempt.answers[questionIndex] = newAnswers;
    this.recordTimeSpent(questionIndex);

    this.callbacks?.onAnswerChange(questionIndex, newAnswers);
    void this.saveToDexie();
  }

  public setShortAnswer(questionIndex: number, value: string): void {
    if (!this.isRunning() || !this.currentAttempt || !this.currentExam) return;
    if (this.hasWallClockExpired()) return;
    if (!this.currentAttempt.shortAnswers) {
      this.currentAttempt.shortAnswers = {};
    }
    this.currentAttempt.shortAnswers[questionIndex] = value;
    this.currentAttempt.answers[questionIndex] = value.trim().length > 0 ? [0] : [];
    this.recordTimeSpent(questionIndex);
    this.callbacks?.onAnswerChange(questionIndex, this.currentAttempt.answers[questionIndex]!);
    void this.saveToDexie();
  }

  public toggleFlag(questionIndex: number): boolean {
    if (!this.currentAttempt) return false;
    const flags = this.currentAttempt.flaggedQuestions;
    const exists = flags.includes(questionIndex);

    if (exists) {
      this.currentAttempt.flaggedQuestions = flags.filter((i) => i !== questionIndex);
    } else {
      this.currentAttempt.flaggedQuestions = [...flags, questionIndex];
    }

    void this.saveToDexie();
    this.callbacks?.onAnswerChange(questionIndex, this.currentAttempt.answers[questionIndex] || []);
    return !exists;
  }

  public toggleEliminateOption(questionIndex: number, optionIndex: number): boolean {
    if (!this.currentAttempt) return false;
    const eliminated = this.currentAttempt.eliminatedOptions[questionIndex] || [];
    const isEliminated = eliminated.includes(optionIndex);

    const updated = isEliminated
      ? eliminated.filter((i) => i !== optionIndex)
      : [...eliminated, optionIndex];

    this.currentAttempt.eliminatedOptions[questionIndex] = updated;
    void this.saveToDexie();
    return !isEliminated;
  }

  public setCurrentQuestionIndex(newIndex: number): void {
    if (this.currentQuestionIndex !== newIndex) {
      this.recordTimeSpent(this.currentQuestionIndex);
      this.currentQuestionIndex = newIndex;
      this.questionStartTime = Date.now();
    }
  }

  public pause(): void {
    if (this.isRunning()) {
      this.state = 'PAUSED';
      this.recordTimeSpent(this.currentQuestionIndex);
      clearInterval(this.timerInterval);
      if (this.currentAttempt && this.targetEndWallTime > 0) {
        const remainingMs = Math.max(0, this.targetEndWallTime - Date.now());
        this.currentAttempt.timeRemainingSeconds = Math.ceil(remainingMs / 1000);
      }
      this.callbacks?.onStateChange(this.state);
    }
  }

  public resume(): void {
    if (this.isPaused()) {
      this.state = 'RUNNING';
      this.questionStartTime = Date.now();
      this.startTimer();
      this.callbacks?.onStateChange(this.state);
    }
  }

  public async submit(): Promise<ExamAttempt | null> {
    if (this.submitPromise) return this.submitPromise;
    if (!this.currentAttempt || !this.currentExam) return null;
    if (this.isSubmitted()) return this.getAttempt();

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

    try {
      await localDB.saveAttempt(finalized);
    } catch (err) {
      console.warn('[Submit LocalDB Save Warning]:', err);
    }

    try {
      await analyticsService.recordAttemptMastery(this.currentExam, finalized);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'MissingAPIError')) {
        console.warn('[Submit Mastery Update Warning]:', err);
      }
    }

    this.callbacks?.onStateChange(this.state);
    this.callbacks?.onExamSubmitted(finalized);

    return finalized;
  }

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

    try {
      await localDB.saveAttempt(finalized);
    } catch (err) {
      console.warn('[Recovery LocalDB Save Warning]:', err);
    }

    try {
      await analyticsService.recordAttemptMastery(this.currentExam, finalized);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'MissingAPIError')) {
        console.warn('[Recovery Mastery Update Warning]:', err);
      }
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

    if (isUnlimited) {
      this.targetEndWallTime = 0;
      this.lastReportedSeconds = -1;
      this.callbacks?.onTimerTick(0, false, true);
      this.timerInterval = setInterval(() => {
        if (!this.currentAttempt) return;
        const elapsedSeconds = Math.max(0, Math.floor((Date.now() - this.currentAttempt.startedAt) / 1000));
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
    this.callbacks?.onTimerTick(
      this.currentAttempt.timeRemainingSeconds,
      this.currentAttempt.timeRemainingSeconds <= 300,
      false
    );

    // Wall-clock delta timer (250ms tick) immune to background tab throttling drift
    this.timerInterval = setInterval(() => {
      if (!this.currentAttempt) return;

      const now = Date.now();
      const remainingMs = Math.max(0, this.targetEndWallTime - now);
      const remainingSeconds = Math.ceil(remainingMs / 1000);

      this.currentAttempt.timeRemainingSeconds = remainingSeconds;

      if (remainingSeconds !== this.lastReportedSeconds) {
        this.lastReportedSeconds = remainingSeconds;
        const isWarning = remainingSeconds <= 300;
        this.callbacks?.onTimerTick(remainingSeconds, isWarning, false);
      }

      if (now >= this.targetEndWallTime || remainingSeconds <= 0) {
        this.stopIntervals();
        void this.submit();
      }
    }, 250);
  }

  private startAutoSave(): void {
    clearInterval(this.autoSaveInterval);
    this.autoSaveInterval = setInterval(() => {
      void this.saveToDexie();
    }, 2000);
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
    let wrongCount = 0;
    let unansweredCount = 0;
    const totalQ = this.currentExam.questions.length;

    this.currentExam.questions.forEach((q, idx) => {
      const selected = this.currentAttempt!.answers[idx] || [];
      const shortVal = this.currentAttempt!.shortAnswers?.[idx];
      const answered = isQuestionAnswered(q, selected, shortVal);
      const correct = isQuestionCorrect(q, selected, shortVal);

      if (!answered) unansweredCount++;
      else if (correct) correctCount++;
      else wrongCount++;
    });

    const score10 = computeFeScore10(correctCount, totalQ);
    const accuracy = totalQ > 0 ? Math.round((correctCount / totalQ) * 100) : 0;

    this.currentAttempt.isCompleted = true;
    this.currentAttempt.submittedAt = Date.now();
    this.currentAttempt.score = score10;
    this.currentAttempt.score10 = score10;
    this.currentAttempt.totalScore = 10;
    this.currentAttempt.scorePercentage = accuracy;
    this.currentAttempt.accuracy = accuracy;
    this.currentAttempt.correctCount = correctCount;
    this.currentAttempt.wrongCount = wrongCount;
    this.currentAttempt.unansweredCount = unansweredCount;
    this.currentAttempt.passed = score10 >= FE_PASS_THRESHOLD;
  }

  private stopIntervals(): void {
    clearInterval(this.timerInterval);
    clearInterval(this.autoSaveInterval);
  }
}

export const examStateMachine = new ExamStateMachine();
