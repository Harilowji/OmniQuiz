/**
 * src/shared/types/index.ts - Core Domain Types for OmniQuiz FE (FPT University)
 * Strictly typed, local-first, lean architecture.
 */

export type QuestionType = 'single' | 'multiple' | 'true_false' | 'short_answer';

export interface Question {
  id: string;
  index: number;
  text: string;
  type: QuestionType;
  options: string[];
  correctAnswer: number[];
  /** Optional expected number of selections for multi-select FE questions (e.g. "Choose 2 answers") */
  expectedAnswerCount?: number;
  shortAnswerKey?: string;
  explanation?: string;
  passage?: string;
  subject?: string;
  imageUrl?: string;
  mediaUrl?: string;
  codeSnippet?: {
    code: string;
    language: string;
  };
  rawText?: string;
}

export type ExamSourceType =
  | 'docx'
  | 'pdf'
  | 'txt'
  | 'csv'
  | 'tsv'
  | 'paste'
  | 'json'
  | 'sample'
  | 'retry'
  | 'studio';

export interface ExamMeta {
  id: string;
  /** Canonical parent exam ID when this exam is a retry / wrong-question practice session */
  sourceExamId?: string;
  title: string;
  description?: string;
  durationMinutes: number;
  totalQuestions: number;
  /** FPT course code or subject label, e.g. PRF192, PRO192, DBI202, MAD101, OSG202 */
  subject: string;
  courseCode?: string;
  sourceType?: ExamSourceType;
  createdAt: string;
  updatedAt: string;
}

export interface Exam extends ExamMeta {
  questions: Question[];
}

export type StudyMode = 'exam' | 'practice' | 'flashcard';

export type ExamSelectionMode = 'all' | 'random' | 'range';

export interface ExamSliceConfig {
  selectionMode: ExamSelectionMode;
  randomCount?: number;
  rangeStart?: number; // 1-indexed inclusive
  rangeEnd?: number; // 1-indexed inclusive
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
}

export type QuestionCardStatus = 'unanswered' | 'answered' | 'flagged' | 'current';

export interface ExamAttempt {
  id: string;
  examId: string;
  examTitle: string;
  mode: StudyMode;
  startedAt: number;
  submittedAt?: number;
  timeRemainingSeconds: number;
  totalDurationSeconds: number;
  answers: Record<number, number[]>; // 0-based question index -> selected option indices (0..5 for A..F)
  shortAnswers?: Record<number, string>;
  flaggedQuestions: number[]; // 0-based question indices
  eliminatedOptions: Record<number, number[]>;
  isCompleted: boolean;
  /** FE 10-point scale score (0.00 - 10.00) */
  score?: number;
  /** Legacy compatibility: total score scale (10) */
  totalScore?: number;
  score10?: number;
  scorePercentage?: number;
  correctCount?: number;
  wrongCount?: number;
  unansweredCount?: number;
  passed?: boolean;
  accuracy?: number;
  timeSpentPerQuestion: Record<number, number>;
}

export interface ExamResultSummary {
  attemptId: string;
  examId: string;
  examTitle: string;
  totalQuestions: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  /** Score on FE 10.00 scale */
  score10: number;
  scorePercentage: number;
  /** FPT FE passing threshold: >= 4.00 */
  passed: boolean;
  /** Safe passing margin: >= 5.00 */
  safePass: boolean;
  totalTimeSpentSeconds: number;
  averageTimePerQuestion: number;
  wrongQuestionIndices: number[];
  unansweredQuestionIndices: number[];
  missedQuestionIndices: number[];
  flaggedQuestionIndices: number[];
}

export type SM2Rating = 0 | 1 | 2 | 3 | 4 | 5;

export interface FlashcardItem {
  id: string;
  questionId: string;
  front: string;
  back: string;
  explanation?: string;
  repetitions: number;
  interval: number;
  easeFactor: number;
  dueDate: number;
  lastReviewedAt?: number;
  history: Array<{
    reviewedAt: number;
    rating: SM2Rating;
    interval: number;
  }>;
}

export type ParserFileType = 'pdf' | 'docx' | 'txt' | 'csv' | 'tsv' | 'json' | 'auto';

export interface ParserWorkerPayload {
  fileBuffer: ArrayBuffer;
  fileName: string;
  fileType: ParserFileType;
  subjectHint?: string;
}

export interface ParserWarning {
  questionIndex: number;
  type: 'missing_options' | 'missing_answer' | 'irregular_format';
  message: string;
}

export interface ParserWorkerResult {
  success: boolean;
  examTitle: string;
  description?: string;
  courseCode?: string;
  durationMinutes?: number;
  questions: Question[];
  warnings?: ParserWarning[];
  rawExtractedText?: string;
  diagramBlobs?: Record<string, string>;
  error?: string;
}

export interface QuestionMasteryRecord {
  /** Composite key: `${examId}::${questionId}` */
  id: string;
  examId: string;
  questionId: string;
  correctStreak: number;
  wrongCount: number;
  correctCount: number;
  /** True once answered wrong and not yet answered right 2 consecutive times */
  needsReview: boolean;
  /** True when answered right >= 1 time and not currently needing review */
  mastered: boolean;
  lastAttemptedAt: number;
}

export interface ExamMasteryStats {
  examId: string;
  totalQuestions: number;
  masteredCount: number;
  masteryPercent: number;
  wrongQuestionIds: string[];
  wrongCount: number;
}
