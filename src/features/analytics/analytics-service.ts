/**
 * src/features/analytics/analytics-service.ts
 * Lean FE Grading (10.00 scale, PASS >= 4.00), Attempt History, and Wrong-Question Extraction Service.
 */

import type { Exam, ExamAttempt, ExamResultSummary, Question } from '../../shared/types';
import { localDB } from '../../shared/db/dexie-db';

export interface WrongQuestionRecord {
  question: Question;
  examId: string;
  examTitle: string;
  subject: string;
  userAnswers: number[];
  correctAnswers: number[];
  failCount: number;
  lastFailedAt: number;
}

export interface ExamScoreStats {
  examId: string;
  attemptCount: number;
  bestScore10: number;
  latestScore10: number;
  lastAttemptAt: number;
}

export const FE_PASS_THRESHOLD = 4.0;
export const FE_SAFE_PASS_THRESHOLD = 5.0;

/**
 * Strict FPT FE grading for a single question.
 * Multi-select requires exact match (all correct options selected, no extras, no missing).
 */
export function isQuestionCorrect(
  question: Question,
  selectedAnswers?: number[],
  shortAnswer?: string
): boolean {
  if (question.type === 'short_answer') {
    const key = (question.shortAnswerKey || '').trim().toLowerCase();
    const ans = (shortAnswer || '').trim().toLowerCase();
    if (!key || !ans) return false;
    return key.replace(',', '.') === ans.replace(',', '.');
  }

  const correct = Array.from(new Set(question.correctAnswer || [])).sort((a, b) => a - b);
  const selected = Array.from(new Set(selectedAnswers || [])).sort((a, b) => a - b);

  if (correct.length === 0 || selected.length === 0) return false;
  if (selected.length !== correct.length) return false;

  return correct.every((val, i) => selected[i] === val);
}

/**
 * Checks whether the student provided any answer for this question.
 */
export function isQuestionAnswered(
  question: Question,
  selectedAnswers?: number[],
  shortAnswer?: string
): boolean {
  if (question.type === 'short_answer') {
    return (shortAnswer || '').trim().length > 0;
  }
  return Array.isArray(selectedAnswers) && selectedAnswers.length > 0;
}

/**
 * Computes FE 10-point score rounded to 2 decimal places.
 */
export function computeFeScore10(correctCount: number, totalQuestions: number): number {
  if (totalQuestions <= 0) return 0;
  return Math.round((correctCount / totalQuestions) * 1000) / 100;
}

/**
 * Builds a retry exam containing only the questions the student got wrong (or missed).
 * Preserves original question text, options, codeSnippet, imageUrl, mediaUrl, explanation, and correctAnswer.
 */
export function createWrongQuestionsRetryExam(
  exam: Exam,
  attempt: ExamAttempt,
  includeUnanswered: boolean = true
): Exam | null {
  const wrongQuestions: Question[] = [];

  exam.questions.forEach((q, idx) => {
    const selected = attempt.answers[idx] || [];
    const shortVal = attempt.shortAnswers?.[idx];
    const answered = isQuestionAnswered(q, selected, shortVal);
    const correct = isQuestionCorrect(q, selected, shortVal);

    if (!correct && (answered || includeUnanswered)) {
      wrongQuestions.push({
        ...structuredClone(q),
        index: wrongQuestions.length + 1,
      });
    }
  });

  if (wrongQuestions.length === 0) return null;

  const now = new Date().toISOString();
  const baseTitle = exam.title.replace(/^\[Làm lại câu sai\]\s*/i, '');

  return {
    id: `retry_wrong_${exam.id}_${Date.now()}`,
    title: `[Làm lại câu sai] ${baseTitle}`,
    description: `Luyện lại ${wrongQuestions.length} câu làm sai từ "${baseTitle}"`,
    durationMinutes: Math.max(10, Math.ceil(wrongQuestions.length * 1.2)),
    totalQuestions: wrongQuestions.length,
    subject: exam.subject,
    courseCode: exam.courseCode,
    sourceType: 'retry',
    createdAt: now,
    updatedAt: now,
    questions: wrongQuestions,
  };
}

/**
 * Builds a retry exam containing only the flagged questions from an attempt.
 */
export function createFlaggedQuestionsRetryExam(exam: Exam, attempt: ExamAttempt): Exam | null {
  const flaggedSet = new Set(attempt.flaggedQuestions || []);
  const flaggedQuestions: Question[] = [];

  exam.questions.forEach((q, idx) => {
    if (flaggedSet.has(idx)) {
      flaggedQuestions.push({
        ...structuredClone(q),
        index: flaggedQuestions.length + 1,
      });
    }
  });

  if (flaggedQuestions.length === 0) return null;

  const now = new Date().toISOString();
  const baseTitle = exam.title.replace(/^\[Câu cắm cờ\]\s*/i, '');

  return {
    id: `retry_flagged_${exam.id}_${Date.now()}`,
    title: `[Câu cắm cờ] ${baseTitle}`,
    description: `Ôn tập ${flaggedQuestions.length} câu đã cắm cờ từ "${baseTitle}"`,
    durationMinutes: Math.max(10, Math.ceil(flaggedQuestions.length * 1.2)),
    totalQuestions: flaggedQuestions.length,
    subject: exam.subject,
    courseCode: exam.courseCode,
    sourceType: 'retry',
    createdAt: now,
    updatedAt: now,
    questions: flaggedQuestions,
  };
}

export class AnalyticsService {
  /**
   * Grade an exam attempt on the FPT FE 10.00 scale.
   */
  public generateReport(exam: Exam, attempt: ExamAttempt): ExamResultSummary {
    const totalQuestions = exam.questions.length;
    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;

    const wrongQuestionIndices: number[] = [];
    const unansweredQuestionIndices: number[] = [];
    const missedQuestionIndices: number[] = [];

    exam.questions.forEach((q, idx) => {
      const selected = attempt.answers[idx] || [];
      const shortVal = attempt.shortAnswers?.[idx];
      const answered = isQuestionAnswered(q, selected, shortVal);
      const correct = isQuestionCorrect(q, selected, shortVal);

      if (!answered) {
        unansweredCount++;
        unansweredQuestionIndices.push(idx);
        missedQuestionIndices.push(idx);
      } else if (correct) {
        correctCount++;
      } else {
        wrongCount++;
        wrongQuestionIndices.push(idx);
        missedQuestionIndices.push(idx);
      }
    });

    const score10 = computeFeScore10(correctCount, totalQuestions);
    const scorePercentage = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;

    const recordedTime = Object.values(attempt.timeSpentPerQuestion || {}).reduce((a, b) => a + b, 0);
    const wallElapsed =
      attempt.submittedAt && attempt.startedAt
        ? Math.max(0, Math.round((attempt.submittedAt - attempt.startedAt) / 1000))
        : 0;
    const totalTimeSpentSeconds = recordedTime > 0 ? recordedTime : wallElapsed;
    const averageTimePerQuestion =
      totalQuestions > 0 ? Math.round(totalTimeSpentSeconds / totalQuestions) : 0;

    return {
      attemptId: attempt.id,
      examId: exam.id,
      examTitle: exam.title,
      totalQuestions,
      correctCount,
      wrongCount,
      unansweredCount,
      score10,
      scorePercentage,
      passed: score10 >= FE_PASS_THRESHOLD,
      safePass: score10 >= FE_SAFE_PASS_THRESHOLD,
      totalTimeSpentSeconds,
      averageTimePerQuestion,
      wrongQuestionIndices,
      unansweredQuestionIndices,
      missedQuestionIndices,
      flaggedQuestionIndices: [...(attempt.flaggedQuestions || [])],
    };
  }

  /**
   * Fetch completed score history for a specific exam or across all exams.
   */
  public async getAttemptHistory(examId?: string): Promise<ExamAttempt[]> {
    const attempts = examId
      ? await localDB.getAttemptsByExam(examId)
      : await localDB.getAllAttempts();
    return attempts.filter((a) => a.isCompleted);
  }

  /**
   * Aggregate best & latest FE scores per exam for the Lobby Library cards.
   */
  public async getExamScoreStatsMap(): Promise<Map<string, ExamScoreStats>> {
    const completed = await this.getAttemptHistory();
    const map = new Map<string, ExamScoreStats>();

    for (const att of completed) {
      const score10 = this.extractScore10(att);
      const ts = att.submittedAt || att.startedAt;
      const existing = map.get(att.examId);
      if (!existing) {
        map.set(att.examId, {
          examId: att.examId,
          attemptCount: 1,
          bestScore10: score10,
          latestScore10: score10,
          lastAttemptAt: ts,
        });
      } else {
        existing.attemptCount += 1;
        existing.bestScore10 = Math.max(existing.bestScore10, score10);
        if (ts > existing.lastAttemptAt) {
          existing.latestScore10 = score10;
          existing.lastAttemptAt = ts;
        }
      }
    }

    return map;
  }

  /**
   * Extract all wrong questions from local attempt history (filtered by examId if provided).
   */
  public async getWrongQuestions(examId?: string): Promise<WrongQuestionRecord[]> {
    const completed = await this.getAttemptHistory(examId);
    const examCache = new Map<string, Exam | undefined>();
    const wrongMap = new Map<string, WrongQuestionRecord>();

    for (const att of completed) {
      let exam = examCache.get(att.examId);
      if (!examCache.has(att.examId)) {
        exam = await localDB.getExamById(att.examId);
        examCache.set(att.examId, exam);
      }
      if (!exam) continue;

      exam.questions.forEach((q, idx) => {
        const selected = att.answers[idx] || [];
        const shortVal = att.shortAnswers?.[idx];
        const answered = isQuestionAnswered(q, selected, shortVal);
        if (!answered) return;

        const correct = isQuestionCorrect(q, selected, shortVal);
        if (!correct) {
          const key = `${exam!.id}::${q.id || idx}`;
          const prev = wrongMap.get(key);
          const ts = att.submittedAt || att.startedAt;
          if (prev) {
            prev.failCount += 1;
            prev.userAnswers = selected;
            prev.lastFailedAt = Math.max(prev.lastFailedAt, ts);
          } else {
            wrongMap.set(key, {
              question: structuredClone(q),
              examId: exam!.id,
              examTitle: exam!.title,
              subject: exam!.courseCode || exam!.subject || 'FE',
              userAnswers: selected,
              correctAnswers: [...q.correctAnswer],
              failCount: 1,
              lastFailedAt: ts,
            });
          }
        }
      });
    }

    return Array.from(wrongMap.values()).sort(
      (a, b) => b.failCount - a.failCount || b.lastFailedAt - a.lastFailedAt
    );
  }

  /**
   * Build a consolidated retry Exam from historical wrong questions.
   */
  public createRetryExamFromHistory(records: WrongQuestionRecord[], titleSuffix = 'Tổng hợp'): Exam | null {
    if (records.length === 0) return null;
    const now = new Date().toISOString();
    const questions: Question[] = records.map((r, idx) => ({
      ...structuredClone(r.question),
      index: idx + 1,
    }));

    return {
      id: `retry_history_${Date.now()}`,
      title: `Ôn lại câu sai — ${titleSuffix} (${questions.length} câu)`,
      description: `Tổng hợp ${questions.length} câu hỏi bạn từng làm sai.`,
      durationMinutes: Math.max(10, Math.ceil(questions.length * 1.2)),
      totalQuestions: questions.length,
      subject: records[0]?.subject || 'FE',
      sourceType: 'retry',
      createdAt: now,
      updatedAt: now,
      questions,
    };
  }

  private extractScore10(att: ExamAttempt): number {
    if (typeof att.score10 === 'number') return att.score10;
    if (typeof att.score === 'number') {
      const total = att.totalScore || 10;
      if (total === 10) return Math.round(att.score * 100) / 100;
      return Math.round((att.score / total) * 1000) / 100;
    }
    return 0;
  }
}

export const analyticsService = new AnalyticsService();
