/**
 * src/features/analytics/analytics-service.ts
 * Lean FE Grading (10.00 scale, PASS >= 4.00), Attempt History,
 * Per-Question Mastery Tracking (auto-clear wrong after 2 consecutive correct answers),
 * Wrong-Question Session Builders, and Clean .TXT / Quizlet .TSV Exporters.
 */

import type {
  Exam,
  ExamAttempt,
  ExamMasteryStats,
  ExamResultSummary,
  Question,
  QuestionMasteryRecord,
} from '../../shared/types';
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
export const WRONG_AUTO_CLEAR_STREAK = 2;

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
 * Pure state transition for per-question mastery:
 * - Wrong answer: wrongCount++, correctStreak = 0, needsReview = true, mastered = false
 * - Correct answer: correctCount++, correctStreak++
 *   - If previously in needsReview: cleared only when correctStreak >= 2 (WRONG_AUTO_CLEAR_STREAK)
 *   - Once not in needsReview and correctCount >= 1: mastered = true
 */
export function applyQuestionMasteryOutcome(
  prev: QuestionMasteryRecord | undefined,
  examId: string,
  questionId: string,
  isCorrect: boolean,
  timestamp: number = Date.now()
): QuestionMasteryRecord {
  const id = `${examId}::${questionId}`;

  if (!isCorrect) {
    return {
      id,
      examId,
      questionId,
      correctStreak: 0,
      wrongCount: (prev?.wrongCount ?? 0) + 1,
      correctCount: prev?.correctCount ?? 0,
      needsReview: true,
      mastered: false,
      lastAttemptedAt: timestamp,
    };
  }

  const nextStreak = (prev?.correctStreak ?? 0) + 1;
  const nextCorrectCount = (prev?.correctCount ?? 0) + 1;
  const stillNeedsReview = prev?.needsReview ? nextStreak < WRONG_AUTO_CLEAR_STREAK : false;

  return {
    id,
    examId,
    questionId,
    correctStreak: nextStreak,
    wrongCount: prev?.wrongCount ?? 0,
    correctCount: nextCorrectCount,
    needsReview: stillNeedsReview,
    mastered: nextCorrectCount >= 1 && !stillNeedsReview,
    lastAttemptedAt: timestamp,
  };
}

/**
 * Computes ExamMasteryStats from an Exam and its QuestionMasteryRecord list.
 * masteryPercent = (questions answered right >= 1 time AND not in wrong list) / totalQuestions * 100
 */
export function computeExamMasteryStats(
  exam: Exam,
  records: QuestionMasteryRecord[]
): ExamMasteryStats {
  const recordByQId = new Map<string, QuestionMasteryRecord>();
  for (const r of records) {
    if (r.examId === exam.id) {
      recordByQId.set(r.questionId, r);
    }
  }

  const totalQuestions = exam.questions.length;
  let masteredCount = 0;
  const wrongQuestionIds: string[] = [];

  for (const q of exam.questions) {
    const rec = recordByQId.get(q.id);
    if (!rec) continue;
    if (rec.needsReview) {
      wrongQuestionIds.push(q.id);
    } else if (rec.correctCount >= 1 && rec.mastered) {
      masteredCount++;
    }
  }

  const masteryPercent = totalQuestions > 0 ? Math.round((masteredCount / totalQuestions) * 100) : 0;

  return {
    examId: exam.id,
    totalQuestions,
    masteredCount,
    masteryPercent,
    wrongQuestionIds,
    wrongCount: wrongQuestionIds.length,
  };
}

/**
 * Builds a focused retry Exam from an Exam's currently tracked wrongQuestionIds.
 * Preserves sourceExamId so answering correctly twice automatically clears questions from the source exam's wrong bank.
 */
export function createExamWrongQuestionsSession(
  exam: Exam,
  wrongQuestionIds: string[]
): Exam | null {
  const wrongSet = new Set(wrongQuestionIds);
  const selected = exam.questions
    .filter((q) => wrongSet.has(q.id))
    .map((q, idx) => ({
      ...structuredClone(q),
      index: idx + 1,
    }));

  if (selected.length === 0) return null;

  const now = new Date().toISOString();
  const baseTitle = exam.title.replace(/^\[(?:Ôn câu sai|Làm lại câu sai)\]\s*/i, '');
  const canonicalSourceId = exam.sourceExamId || exam.id;

  return {
    id: `retry_mastery_${canonicalSourceId}_${Date.now()}`,
    sourceExamId: canonicalSourceId,
    title: `[Ôn câu sai] ${baseTitle}`,
    description: `Ôn tập ${selected.length} câu cần ghi nhớ từ "${baseTitle}" (đúng 2 lần liên tiếp để gỡ khỏi sổ sai)`,
    durationMinutes: Math.max(10, Math.ceil(selected.length * 1.2)),
    totalQuestions: selected.length,
    subject: exam.subject,
    courseCode: exam.courseCode,
    sourceType: 'retry',
    createdAt: now,
    updatedAt: now,
    questions: selected,
  };
}

/**
 * Builds a retry exam containing only the questions the student got wrong (or missed).
 * Preserves sourceExamId, question text, options, codeSnippet, imageUrl, mediaUrl, explanation, and correctAnswer.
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
  const canonicalSourceId = exam.sourceExamId || exam.id;

  return {
    id: `retry_wrong_${canonicalSourceId}_${Date.now()}`,
    sourceExamId: canonicalSourceId,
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
  const canonicalSourceId = exam.sourceExamId || exam.id;

  return {
    id: `retry_flagged_${canonicalSourceId}_${Date.now()}`,
    sourceExamId: canonicalSourceId,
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

/**
 * Exports a cleaned Exam into clean OmniQuiz FE plain-text format (.txt) for easy sharing.
 */
export function exportExamToTxt(exam: Exam): string {
  const lines: string[] = [
    `[TITLE]: ${exam.title}`,
    `[COURSE]: ${exam.courseCode || exam.subject || 'FE'}`,
    `[TIME]: ${exam.durationMinutes || 60}`,
    '',
  ];

  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  exam.questions.forEach((q, idx) => {
    lines.push(`Question ${idx + 1}: ${q.text.trim()}`);
    if (q.codeSnippet?.code && !/```/.test(q.text)) {
      lines.push(`\`\`\`${q.codeSnippet.language || 'c'}`);
      lines.push(q.codeSnippet.code.trim());
      lines.push('```');
    }
    q.options.forEach((opt, optIdx) => {
      const letter = letters[optIdx] || String(optIdx + 1);
      const star = q.correctAnswer.includes(optIdx) ? '*' : '';
      lines.push(`${star}${letter}. ${opt.trim()}`);
    });
    if (q.correctAnswer.length > 0) {
      const ansLetters = q.correctAnswer.map((i) => letters[i] || String(i + 1)).join(', ');
      lines.push(`Answer: ${ansLetters}`);
    } else if (q.shortAnswerKey?.trim()) {
      lines.push(`Answer: ${q.shortAnswerKey.trim()}`);
    }
    if (q.explanation?.trim()) {
      lines.push(`Explanation: ${q.explanation.trim()}`);
    }
    lines.push('');
  });

  return lines.join('\n').trim() + '\n';
}

/**
 * Exports a cleaned Exam into Quizlet-compatible UTF-8 TSV (Term<TAB>Definition per line).
 */
export function exportExamToQuizletTsv(exam: Exam): string {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const sanitizeCell = (raw: string): string =>
    raw
      .replace(/\t+/g, '  ')
      .replace(/\r?\n+/g, ' | ')
      .replace(/\s{2,}/g, ' ')
      .trim();

  const rows: string[] = [];

  exam.questions.forEach((q) => {
    const stemParts = [q.text.trim()];
    if (q.codeSnippet?.code && !q.text.includes(q.codeSnippet.code.trim())) {
      stemParts.push(q.codeSnippet.code.trim());
    }
    const optsPart = q.options
      .map((opt, idx) => `${letters[idx] || idx + 1}. ${opt.trim()}`)
      .join(' | ');
    const term = sanitizeCell(optsPart ? `${stemParts.join(' ')} | ${optsPart}` : stemParts.join(' '));

    let def = '';
    if (q.correctAnswer.length > 0) {
      def = q.correctAnswer
        .map((idx) => `${letters[idx] || idx + 1}. ${q.options[idx] ?? ''}`)
        .join('; ');
    } else if (q.shortAnswerKey?.trim()) {
      def = q.shortAnswerKey.trim();
    } else {
      def = '(Chưa có đáp án)';
    }

    if (q.explanation?.trim()) {
      def = `${def} — ${q.explanation.trim()}`;
    }

    rows.push(`${term}\t${sanitizeCell(def)}`);
  });

  return rows.join('\n') + (rows.length > 0 ? '\n' : '');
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
   * Records answered question outcomes from a completed attempt into Dexie `questionMastery`.
   * Links retry sessions back to `exam.sourceExamId` so clearing wrong questions updates the source exam's Mastery %.
   */
  public async recordAttemptMastery(exam: Exam, attempt: ExamAttempt): Promise<ExamMasteryStats> {
    const targetExamId = exam.sourceExamId || exam.id;
    const existingList = await localDB.getQuestionMasteryByExam(targetExamId);
    const existingMap = new Map<string, QuestionMasteryRecord>(
      existingList.map((r) => [r.questionId, r])
    );

    const timestamp = attempt.submittedAt || Date.now();
    const updatedRecords: QuestionMasteryRecord[] = [];

    exam.questions.forEach((q, idx) => {
      const selected = attempt.answers[idx] || [];
      const shortVal = attempt.shortAnswers?.[idx];
      if (!isQuestionAnswered(q, selected, shortVal)) return;

      const isCorrect = isQuestionCorrect(q, selected, shortVal);
      const next = applyQuestionMasteryOutcome(
        existingMap.get(q.id),
        targetExamId,
        q.id,
        isCorrect,
        timestamp
      );
      existingMap.set(q.id, next);
      updatedRecords.push(next);
    });

    if (updatedRecords.length > 0) {
      await localDB.bulkPutQuestionMastery(updatedRecords);
    }

    const parentExam = (await localDB.getExamById(targetExamId)) || exam;
    return computeExamMasteryStats(parentExam, Array.from(existingMap.values()));
  }

  /**
   * Returns mastery stats for every exam in the provided list.
   */
  public async getExamMasteryStatsMap(exams: Exam[]): Promise<Map<string, ExamMasteryStats>> {
    const allRecords = await localDB.getAllQuestionMastery();
    const byExam = new Map<string, QuestionMasteryRecord[]>();
    for (const r of allRecords) {
      const arr = byExam.get(r.examId);
      if (arr) arr.push(r);
      else byExam.set(r.examId, [r]);
    }

    const statsMap = new Map<string, ExamMasteryStats>();
    for (const exam of exams) {
      const records = byExam.get(exam.id) || [];
      statsMap.set(exam.id, computeExamMasteryStats(exam, records));
    }
    return statsMap;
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
   * Extract active wrong questions needing review.
   * Uses `questionMastery` (where auto-cleared 2x-streak questions are removed) when present,
   * and falls back to attempt history for exams without mastery records.
   */
  public async getWrongQuestions(examId?: string): Promise<WrongQuestionRecord[]> {
    const masteryRecords = examId
      ? await localDB.getQuestionMasteryByExam(examId)
      : await localDB.getAllQuestionMastery();

    const examsWithMastery = new Set(masteryRecords.map((r) => r.examId));
    const examCache = new Map<string, Exam | undefined>();
    const wrongMap = new Map<string, WrongQuestionRecord>();

    const getExam = async (id: string): Promise<Exam | undefined> => {
      if (!examCache.has(id)) {
        examCache.set(id, await localDB.getExamById(id));
      }
      return examCache.get(id);
    };

    // 1. Active mastery records still needing review
    for (const rec of masteryRecords) {
      if (!rec.needsReview) continue;
      const exam = await getExam(rec.examId);
      if (!exam) continue;
      const q = exam.questions.find((item) => item.id === rec.questionId);
      if (!q) continue;

      wrongMap.set(`${exam.id}::${q.id}`, {
        question: structuredClone(q),
        examId: exam.id,
        examTitle: exam.title,
        subject: exam.courseCode || exam.subject || 'FE',
        userAnswers: [],
        correctAnswers: [...q.correctAnswer],
        failCount: Math.max(1, rec.wrongCount),
        lastFailedAt: rec.lastAttemptedAt,
      });
    }

    // 2. Fallback for legacy attempts belonging to exams without mastery records yet
    const completed = await this.getAttemptHistory(examId);
    for (const att of completed) {
      if (examsWithMastery.has(att.examId)) continue;
      const exam = await getExam(att.examId);
      if (!exam) continue;

      exam.questions.forEach((q, idx) => {
        const selected = att.answers[idx] || [];
        const shortVal = att.shortAnswers?.[idx];
        if (!isQuestionAnswered(q, selected, shortVal)) return;

        if (!isQuestionCorrect(q, selected, shortVal)) {
          const key = `${exam.id}::${q.id || idx}`;
          const prev = wrongMap.get(key);
          const ts = att.submittedAt || att.startedAt;
          if (prev) {
            prev.failCount += 1;
            prev.userAnswers = selected;
            prev.lastFailedAt = Math.max(prev.lastFailedAt, ts);
          } else {
            wrongMap.set(key, {
              question: structuredClone(q),
              examId: exam.id,
              examTitle: exam.title,
              subject: exam.courseCode || exam.subject || 'FE',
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

    const uniqueExamIds = Array.from(new Set(records.map((r) => r.examId)));

    return {
      id: `retry_history_${Date.now()}`,
      sourceExamId: uniqueExamIds.length === 1 ? uniqueExamIds[0] : undefined,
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
