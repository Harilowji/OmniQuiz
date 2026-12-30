import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ExamStateMachine } from '../src/features/exam-engine/exam-state-machine';
import { localDB } from '../src/shared/db/dexie-db';
import type { Exam } from '../src/shared/types';

if (typeof window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}

describe('Delta Wall-Clock Timer & Anti-Drift Engine', () => {
  let fsm: ExamStateMachine;

  const mockExam: Exam = {
    id: 'timer_exam_1',
    title: 'PRF192 Delta Timer Test',
    subject: 'PRF192',
    courseCode: 'PRF192',
    durationMinutes: 10,
    totalQuestions: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questions: [
      {
        id: 'q1',
        index: 1,
        text: '1 + 1 = ?',
        type: 'single',
        options: ['1', '2', '3', '4'],
        correctAnswer: [1],
      },
    ],
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(localDB, 'saveActiveSession').mockResolvedValue();
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_1');
    fsm = new ExamStateMachine();
  });

  afterEach(() => {
    fsm.reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('should initialize timer with accurate total seconds from exam duration', async () => {
    await fsm.startSession(mockExam, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    const attempt = fsm.getAttempt();
    expect(attempt).not.toBeNull();
    expect(attempt?.timeRemainingSeconds).toBe(600);
    expect(attempt?.totalDurationSeconds).toBe(600);
  });

  it('should accurately calculate delta when browser tab is throttled for 30 seconds', async () => {
    const tickCallback = vi.fn();

    await fsm.startSession(mockExam, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: tickCallback,
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    vi.advanceTimersByTime(30000);

    const attempt = fsm.getAttempt();
    expect(attempt?.timeRemainingSeconds).toBe(570);
    expect(tickCallback).toHaveBeenCalledWith(570, false, false);
  });

  it('should automatically submit exam when wall-clock target is reached or passed', async () => {
    const submitCallback = vi.fn();

    await fsm.startSession(mockExam, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: submitCallback,
    });

    await vi.advanceTimersByTimeAsync(601000);

    expect(fsm.getState()).toBe('SUBMITTED');
    expect(fsm.isSubmitted()).toBe(true);
    expect(submitCallback).toHaveBeenCalled();
  });

  it('should preserve remaining time when paused and resume from accurate delta', async () => {
    await fsm.startSession(mockExam, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    vi.advanceTimersByTime(10000);
    expect(fsm.getAttempt()?.timeRemainingSeconds).toBe(590);

    fsm.pause();
    expect(fsm.isPaused()).toBe(true);

    vi.advanceTimersByTime(300000);
    expect(fsm.getAttempt()?.timeRemainingSeconds).toBe(590);

    fsm.resume();
    expect(fsm.isRunning()).toBe(true);

    vi.advanceTimersByTime(5000);
    expect(fsm.getAttempt()?.timeRemainingSeconds).toBe(585);
  });
});
