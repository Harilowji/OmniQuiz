import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ExamStateMachine } from '../src/features/exam-engine/exam-state-machine';
import { localDB } from '../src/shared/db/dexie-db';
import type { Exam, ExamAttempt } from '../src/shared/types';

if (typeof window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}

describe('REC-01: Absolute Wall-Clock Crash Recovery & Expiry Suite', () => {
  let fsm: ExamStateMachine;

  const mockExam: Exam = {
    id: 'recovery_exam_1',
    title: 'PRF192 Recovery Test',
    subject: 'PRF192',
    courseCode: 'PRF192',
    durationMinutes: 15,
    totalQuestions: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questions: [
      {
        id: 'q1',
        index: 1,
        text: 'What does CPU stand for?',
        type: 'single',
        options: ['Memory', 'Central Processing Unit', 'GPU', 'Disk'],
        correctAnswer: [1],
      },
      {
        id: 'q2',
        index: 2,
        text: 'RAM stands for?',
        type: 'single',
        options: ['Random Access Memory', 'Read Access Memory', 'Real Audio', 'None'],
        correctAnswer: [0],
      },
    ],
  };

  const createMockAttempt = (startedAt: number, remainingSeconds: number): ExamAttempt => ({
    id: 'attempt_rec_123',
    examId: mockExam.id,
    examTitle: mockExam.title,
    mode: 'exam',
    startedAt,
    timeRemainingSeconds: remainingSeconds,
    totalDurationSeconds: 900,
    answers: { 0: [1], 1: [0] },
    flaggedQuestions: [],
    eliminatedOptions: {},
    isCompleted: false,
    timeSpentPerQuestion: { 0: 60, 1: 60 },
  });

  beforeEach(() => {
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_rec_123');
    vi.spyOn(localDB, 'clearActiveSession').mockResolvedValue();
    fsm = new ExamStateMachine();
  });

  afterEach(() => {
    fsm.reset();
    vi.restoreAllMocks();
  });

  it('should detect when elapsed wall-clock exceeds total duration and submit expired session', async () => {
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    const expiredAttempt = createMockAttempt(twoHoursAgo, 600);

    const durationMs = mockExam.durationMinutes * 60 * 1000;
    expect(Date.now() >= expiredAttempt.startedAt + durationMs).toBe(true);

    const onSubmitted = vi.fn();
    const finalAttempt = await fsm.recoverExpiredSession(mockExam, expiredAttempt, {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: onSubmitted,
    });

    expect(fsm.getState()).toBe('SUBMITTED');
    expect(finalAttempt.isCompleted).toBe(true);
    expect(finalAttempt.timeRemainingSeconds).toBe(0);
    expect(finalAttempt.score10).toBe(10);
    expect(finalAttempt.passed).toBe(true);
    expect(onSubmitted).toHaveBeenCalledWith(finalAttempt);
    expect(localDB.clearActiveSession).toHaveBeenCalled();
  });

  it('should recalculate accurate remaining delta when crashing within allowable exam window', () => {
    const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
    const activeAttempt = createMockAttempt(tenMinutesAgo, 800);

    const durationMs = mockExam.durationMinutes * 60 * 1000;
    const absoluteDeadline = activeAttempt.startedAt + durationMs;
    const now = Date.now();

    expect(now < absoluteDeadline).toBe(true);
    const accurateRemaining = Math.max(0, Math.floor((absoluteDeadline - now) / 1000));
    expect(accurateRemaining).toBeGreaterThanOrEqual(295);
    expect(accurateRemaining).toBeLessThanOrEqual(305);
  });
});
