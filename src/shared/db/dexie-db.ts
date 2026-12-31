/**
 * src/shared/db/dexie-db.ts - Local-First IndexedDB Database via Dexie.js
 * Stores FPT FE exam libraries, attempt history, flashcards, active session checkpoints, and local logs.
 */

import Dexie, { type Table } from 'dexie';
import type { Exam, ExamAttempt, FlashcardItem, QuestionMasteryRecord } from '../types';

export interface ActiveSessionRecord {
  id: string; // key: 'current_active_session'
  attempt: ExamAttempt;
  exam: Exam;
  savedAt: number;
}

export interface SystemLogRecord {
  id: string;
  type: 'error' | 'unhandledrejection' | 'custom';
  message: string;
  stack?: string;
  source?: string;
  url: string;
  timestamp: number;
}

export class OmniQuizDatabase extends Dexie {
  exams!: Table<Exam, string>;
  attempts!: Table<ExamAttempt, string>;
  flashcards!: Table<FlashcardItem, string>;
  activeSession!: Table<ActiveSessionRecord, string>;
  systemLogs!: Table<SystemLogRecord, string>;
  questionMastery!: Table<QuestionMasteryRecord, string>;

  constructor() {
    super('OmniQuizPro_DB');

    this.version(1).stores({
      exams: 'id, title, subject, createdAt, updatedAt',
      attempts: 'id, examId, mode, startedAt, submittedAt, isCompleted',
      flashcards: 'id, questionId, dueDate, interval, easeFactor',
      activeSession: 'id, savedAt',
      profiles: 'id, email, role',
    });

    this.version(2).stores({
      systemLogs: 'id, type, timestamp',
    });

    this.version(3).stores({
      pendingSyncQueue: 'id, type, createdAt',
    });

    // Version 4: Clean local-first schema for OmniQuiz FE (safely drops deprecated cloud tables)
    this.version(4).stores({
      exams: 'id, title, subject, courseCode, createdAt, updatedAt',
      attempts: 'id, examId, mode, startedAt, submittedAt, isCompleted',
      flashcards: 'id, questionId, dueDate, interval, easeFactor',
      activeSession: 'id, savedAt',
      systemLogs: 'id, type, timestamp',
      profiles: null,
      pendingSyncQueue: null,
    });

    // Version 5: Per-question mastery & auto-cleared wrong-question bank
    this.version(5).stores({
      exams: 'id, title, subject, courseCode, createdAt, updatedAt',
      attempts: 'id, examId, mode, startedAt, submittedAt, isCompleted',
      flashcards: 'id, questionId, dueDate, interval, easeFactor',
      activeSession: 'id, savedAt',
      systemLogs: 'id, type, timestamp',
      questionMastery: 'id, examId, questionId, needsReview, mastered, lastAttemptedAt',
    });
  }

  async saveExam(exam: Exam): Promise<string> {
    await this.exams.put(exam);
    return exam.id;
  }

  async deleteExam(id: string): Promise<void> {
    await this.exams.delete(id);
    await this.attempts.where('examId').equals(id).delete();
    await this.questionMastery.where('examId').equals(id).delete();
    try {
      const active = await this.activeSession.get('current_active_session');
      if (active && (active.exam?.id === id || active.exam?.sourceExamId === id)) {
        await this.clearActiveSession();
      }
    } catch {
      // ignore activeSession cleanup error if table unavailable
    }
  }

  async getQuestionMasteryByExam(examId: string): Promise<QuestionMasteryRecord[]> {
    return this.questionMastery.where('examId').equals(examId).toArray();
  }

  async getAllQuestionMastery(): Promise<QuestionMasteryRecord[]> {
    return this.questionMastery.toArray();
  }

  async bulkPutQuestionMastery(records: QuestionMasteryRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.questionMastery.bulkPut(records);
  }

  async getAllExams(): Promise<Exam[]> {
    return this.exams.orderBy('updatedAt').reverse().toArray();
  }

  async getExamById(id: string): Promise<Exam | undefined> {
    return this.exams.get(id);
  }

  async saveActiveSession(attempt: ExamAttempt, exam: Exam): Promise<void> {
    const record: ActiveSessionRecord = {
      id: 'current_active_session',
      attempt,
      exam,
      savedAt: Date.now(),
    };
    await this.activeSession.put(record);
  }

  async loadActiveSession(): Promise<ActiveSessionRecord | null> {
    const session = await this.activeSession.get('current_active_session');
    if (!session) return null;
    if (session.attempt.isCompleted) {
      await this.clearActiveSession();
      return null;
    }
    return session;
  }

  async clearActiveSession(): Promise<void> {
    await this.activeSession.delete('current_active_session');
  }

  async saveAttempt(attempt: ExamAttempt): Promise<string> {
    await this.attempts.put(attempt);
    if (attempt.isCompleted) {
      await this.clearActiveSession();
    }
    return attempt.id;
  }

  async getAllAttempts(): Promise<ExamAttempt[]> {
    const all = await this.attempts.toArray();
    return all.sort((a, b) => (b.submittedAt || b.startedAt) - (a.submittedAt || a.startedAt));
  }

  async getAttemptsByExam(examId: string): Promise<ExamAttempt[]> {
    const items = await this.attempts.where('examId').equals(examId).toArray();
    return items.sort((a, b) => (b.submittedAt || b.startedAt) - (a.submittedAt || a.startedAt));
  }

  async getAttemptById(id: string): Promise<ExamAttempt | undefined> {
    return this.attempts.get(id);
  }

  async getDueFlashcards(now: number = Date.now()): Promise<FlashcardItem[]> {
    return this.flashcards.where('dueDate').belowOrEqual(now).toArray();
  }

  async saveFlashcard(item: FlashcardItem): Promise<void> {
    await this.flashcards.put(item);
  }

  async importQuestionsToFlashcards(exam: Exam): Promise<number> {
    const now = Date.now();
    const flashcards: FlashcardItem[] = exam.questions.map((q) => ({
      id: `fc_${exam.id}_${q.id}`,
      questionId: q.id,
      front: q.text,
      back:
        q.correctAnswer.length > 0
          ? q.correctAnswer
              .map((idx) => `${String.fromCharCode(65 + idx)}. ${q.options[idx] ?? ''}`)
              .join('\n')
          : q.shortAnswerKey || '(Chưa có đáp án)',
      explanation: q.explanation || '',
      repetitions: 0,
      interval: 1,
      easeFactor: 2.5,
      dueDate: now,
      history: [],
    }));

    await this.flashcards.bulkPut(flashcards);
    return flashcards.length;
  }

  async exportBackup(): Promise<string> {
    const [exams, attempts, flashcards, questionMastery] = await Promise.all([
      this.exams.toArray(),
      this.attempts.toArray(),
      this.flashcards.toArray(),
      this.questionMastery.toArray(),
    ]);

    return JSON.stringify(
      {
        version: 5,
        app: 'OmniQuiz FE',
        exportedAt: new Date().toISOString(),
        exams,
        attempts,
        flashcards,
        questionMastery,
      },
      null,
      2
    );
  }

  async importBackup(jsonString: string): Promise<{ success: boolean; count: number }> {
    try {
      const data = JSON.parse(jsonString.replace(/^\uFEFF/, ''));
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Dữ liệu sao lưu không đúng định dạng JSON.');
      }

      // Support importing a single Exam JSON export directly
      if (Array.isArray(data.questions) && typeof data.title === 'string' && data.title.trim().length > 0) {
        const singleExam = data as Exam;
        const now = new Date().toISOString();
        await this.exams.put({
          ...singleExam,
          id:
            typeof singleExam.id === 'string' && singleExam.id.trim().length > 0
              ? singleExam.id
              : `exam_import_${Date.now()}`,
          title: singleExam.title.trim(),
          totalQuestions: singleExam.questions.length,
          createdAt: singleExam.createdAt || now,
          updatedAt: now,
        });
        return { success: true, count: 1 };
      }

      const isValidExam = (item: unknown): item is Exam => {
        if (!item || typeof item !== 'object') return false;
        const rec = item as Record<string, unknown>;
        return (
          typeof rec.id === 'string' &&
          rec.id.trim().length > 0 &&
          typeof rec.title === 'string' &&
          rec.title.trim().length > 0 &&
          Array.isArray(rec.questions)
        );
      };

      const isValidIdRecord = <T extends { id: string }>(item: unknown): item is T => {
        if (!item || typeof item !== 'object') return false;
        const rec = item as Record<string, unknown>;
        return typeof rec.id === 'string' && rec.id.trim().length > 0;
      };

      const validExams = Array.isArray(data.exams) ? data.exams.filter(isValidExam) : [];
      const validAttempts = Array.isArray(data.attempts)
        ? data.attempts.filter(isValidIdRecord<ExamAttempt>)
        : [];
      const validFlashcards = Array.isArray(data.flashcards)
        ? data.flashcards.filter(isValidIdRecord<FlashcardItem>)
        : [];
      const validMastery = Array.isArray(data.questionMastery)
        ? data.questionMastery.filter(isValidIdRecord<QuestionMasteryRecord>)
        : [];

      const count =
        validExams.length + validAttempts.length + validFlashcards.length + validMastery.length;

      if (count === 0) {
        return { success: false, count: 0 };
      }

      if (Array.isArray(data.exams) && (validExams.length > 0 || data.exams.length === 0)) {
        await this.exams.bulkPut(validExams);
      }
      if (Array.isArray(data.attempts) && (validAttempts.length > 0 || data.attempts.length === 0)) {
        await this.attempts.bulkPut(validAttempts);
      }
      if (Array.isArray(data.flashcards) && (validFlashcards.length > 0 || data.flashcards.length === 0)) {
        await this.flashcards.bulkPut(validFlashcards);
      }
      if (
        Array.isArray(data.questionMastery) &&
        (validMastery.length > 0 || data.questionMastery.length === 0)
      ) {
        await this.questionMastery.bulkPut(validMastery);
      }

      return { success: true, count };
    } catch (err) {
      console.error('[Dexie Import Error]', err);
      return { success: false, count: 0 };
    }
  }

  async logSystemError(entry: Omit<SystemLogRecord, 'id' | 'timestamp'>): Promise<string> {
    const record: SystemLogRecord = {
      id: `err_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: Date.now(),
      ...entry,
    };
    try {
      await this.systemLogs.put(record);
    } catch {
      // Best-effort local logging
    }
    return record.id;
  }

  async getSystemLogs(limit = 50): Promise<SystemLogRecord[]> {
    try {
      return await this.systemLogs.orderBy('timestamp').reverse().limit(limit).toArray();
    } catch {
      return [];
    }
  }
}

export const localDB = new OmniQuizDatabase();
export const omniQuizDb = localDB;
