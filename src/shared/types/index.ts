/**
 * OmniQuiz PRO - Core Domain Types & Interfaces
 * Strictly Typed (Zero `any`, Zero Placeholder)
 */

export type QuestionType =
  | 'single'
  | 'multiple'
  | 'true_false'
  | 'fill_in'
  | 'multiple_choice'
  | 'true_false_group'
  | 'short_answer';

export interface TrueFalseSubItem {
  id: 'a' | 'b' | 'c' | 'd';
  text: string;
  isCorrect: boolean;
}

export interface Question {
  id: string;
  index: number;
  text: string;
  type: QuestionType;
  options: string[];
  correctAnswer: number[];
  shortAnswerKey?: string;
  subItems?: TrueFalseSubItem[];
  explanation?: string;
  passage?: string; // Reading comprehension passage for Split View
  subject?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
  points?: number;
  chapter?: string;
  cognitiveLevel?: 'NB' | 'TH' | 'VD' | 'VDC';
  imageUrl?: string; // Auto-cropped diagram or vector from document
  mediaUrl?: string; // Image pasted via Ctrl+V or attached
  codeSnippet?: {
    code: string;
    language: string;
  };
  rawText?: string;
}

export interface ExamMeta {
  id: string;
  title: string;
  description?: string;
  durationMinutes: number;
  totalQuestions: number;
  subject: string;
  createdAt: string;
  updatedAt: string;
  roomCode?: string;
  mode?: 'practice' | 'official';
  examModeStrict?: boolean;
  classId?: string;
  startAt?: string;
  endAt?: string;
  showResultMode?: 'immediate' | 'after_end' | 'never';
  showAnswerMode?: 'immediate' | 'after_end' | 'never';
}

export interface Exam extends ExamMeta {
  questions: Question[];
}

export type StudyMode = 'exam' | 'practice' | 'flashcard' | 'boss_raid';

export type BossId = 'calculus_demon' | 'quantum_entity' | 'omni_president';

export interface BossConfig {
  id: BossId;
  name: string;
  tier: 'A' | 'S' | 'SS';
  maxHp: number;
  expMultiplier: number;
  avatar: string;
  description: string;
  titleAwarded: string;
}

export interface BossBattleState {
  boss: BossConfig;
  bossCurrentHp: number;
  studentHearts: number;
  studentMaxHearts: number;
  combo: number;
  maxCombo: number;
  damageDealt: number;
  isDefeated: boolean;
  totalQuestions: number;
}

export type QuestionCardStatus = 'unanswered' | 'answered' | 'flagged' | 'current' | 'eliminated';

export type ViolationType =
  | 'fullscreen_exit'
  | 'tab_blur'
  | 'visibility_hidden'
  | 'key_violation'
  | 'context_menu'
  | 'copy_paste_attempt'
  | 'dev_tools';

export interface ExamViolation {
  id: string;
  type: ViolationType;
  timestamp: number;
  detail: string;
  tier: 1 | 2 | 3; // 1 = Warning Banner, 2 = Modal Pause, 3 = Auto-submit Freeze
}

export interface ExamAttempt {
  id: string;
  examId: string;
  examTitle: string;
  mode: StudyMode;
  startedAt: number;
  submittedAt?: number;
  timeRemainingSeconds: number;
  totalDurationSeconds: number;
  answers: Record<number, number[]>; // questionIndex -> selected Option Indices
  trueFalseAnswers?: Record<number, Record<'a' | 'b' | 'c' | 'd', boolean | null>>;
  shortAnswers?: Record<number, string>;
  flaggedQuestions: number[]; // question indices
  eliminatedOptions: Record<number, number[]>; // questionIndex -> eliminated option indices
  violations: ExamViolation[];
  isCompleted: boolean;
  score?: number;
  totalScore?: number;
  accuracy?: number;
  timeSpentPerQuestion: Record<number, number>; // questionIndex -> seconds
  feedbackSummary?: string;
}

/**
 * SuperMemo 2 (SM-2) Spaced Repetition Algorithm Types
 */
export type SM2Rating = 0 | 1 | 2 | 3 | 4 | 5;
// 0, 1, 2 = Again (Blackout/Wrong)
// 3 = Hard
// 4 = Good
// 5 = Easy

export interface FlashcardItem {
  id: string;
  questionId: string;
  front: string;
  back: string;
  explanation?: string;
  repetitions: number;
  interval: number; // in days
  easeFactor: number; // default 2.5
  dueDate: number; // timestamp
  lastReviewedAt?: number;
  history: Array<{
    reviewedAt: number;
    rating: SM2Rating;
    interval: number;
  }>;
}

/**
 * Realtime Multiplayer PIN Room Types
 */
export interface RoomParticipant {
  id: string;
  name: string;
  joinedAt: number;
  progress: number; // percentage 0 - 100
  currentQuestion: number;
  score?: number;
  submitted: boolean;
  submittedAt?: number;
}

export interface RoomSession {
  pin: string; // 6 digits
  hostId: string;
  hostName: string;
  examId: string;
  examTitle: string;
  status: 'waiting' | 'in_progress' | 'finished';
  createdAt: string;
  startedAt?: string;
  questions?: Question[];
  participants: Record<string, RoomParticipant>;
}

/**
 * Post-Exam Analytics & Radar Chart Data
 */
export interface SubjectSkillMastery {
  subject: string;
  correct: number;
  total: number;
  masteryPercentage: number;
}

export interface QuestionTimeAnalysis {
  questionIndex: number;
  timeSpentSeconds: number;
  isCorrect: boolean;
  difficulty?: 'easy' | 'medium' | 'hard';
}

export interface ExamAnalyticsReport {
  attemptId: string;
  examTitle: string;
  totalQuestions: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  scorePercentage: number;
  totalTimeSpentSeconds: number;
  averageTimePerQuestion: number;
  subjectRadar: SubjectSkillMastery[];
  timeDistribution: QuestionTimeAnalysis[];
  violations: ExamViolation[];
  recommendations: string[];
}

/**
 * Authentication & Profiles
 */
export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: 'student' | 'teacher' | 'admin';
  avatarUrl?: string;
  createdAt: string;
}

/**
 * Worker Parser Messages
 */
export type ParserFileType = 'pdf' | 'docx' | 'txt' | 'auto';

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
  durationMinutes?: number;
  questions: Question[];
  warnings?: ParserWarning[];
  rawExtractedText?: string;
  diagramBlobs?: Record<string, string>; // questionId -> base64/blob string
  error?: string;
}
