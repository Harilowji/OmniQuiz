import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ExamStateMachine } from '../../src/features/exam-engine/exam-state-machine';
import { localDB } from '../../src/shared/db/dexie-db';
import type { Exam } from '../../src/shared/types';

if (typeof window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}

describe('Exam State Machine & FE Grading Engine', () => {
  let fsm: ExamStateMachine;

  const mockExam: Exam = {
    id: 'test_exam_fe',
    title: 'PRF192 FSM Test',
    subject: 'PRF192',
    courseCode: 'PRF192',
    durationMinutes: 10,
    totalQuestions: 2,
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
      {
        id: 'q2',
        index: 2,
        text: 'Choose 2 even numbers:',
        type: 'multiple',
        expectedAnswerCount: 2,
        options: ['2', '3', '4', '5', '7', '9'],
        correctAnswer: [0, 2],
      },
    ],
  };

  beforeEach(() => {
    vi.spyOn(localDB, 'saveActiveSession').mockResolvedValue();
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_id');
    fsm = new ExamStateMachine();
  });

  afterEach(() => {
    fsm.reset();
    vi.restoreAllMocks();
  });

  it('should initialize strictly in IDLE state', () => {
    expect(fsm.getState()).toBe('IDLE');
    expect(fsm.isIdle()).toBe(true);
    expect(fsm.getAttempt()).toBeNull();
    expect(fsm.getExam()).toBeNull();
  });

  it('should transition to CONFIGURING on configure call', () => {
    fsm.configure(mockExam);
    expect(fsm.getState()).toBe('CONFIGURING');
    expect(fsm.isConfiguring()).toBe(true);
  });

  it('should transition to RUNNING and initialize attempt', async () => {
    const onStateChange = vi.fn();
    await fsm.startSession(mockExam, 'exam', {
      onStateChange,
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    expect(fsm.getState()).toBe('RUNNING');
    expect(onStateChange).toHaveBeenCalledWith('RUNNING');
    expect(fsm.getAttempt()?.timeRemainingSeconds).toBe(600);
  });

  it('should record single-choice and A–F multiple-choice answers accurately', async () => {
    await fsm.startSession(mockExam, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    fsm.selectAnswer(0, 1);
    expect(fsm.getAttempt()?.answers[0]).toEqual([1]);

    fsm.selectAnswer(1, 0);
    fsm.selectAnswer(1, 2);
    fsm.selectAnswer(1, 5);
    expect(fsm.getAttempt()?.answers[1]).toEqual([0, 2, 5]);

    fsm.selectAnswer(1, 5);
    expect(fsm.getAttempt()?.answers[1]).toEqual([0, 2]);
  });

  it('should toggle flags and option elimination', async () => {
    await fsm.startSession(mockExam, 'practice', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    expect(fsm.toggleFlag(0)).toBe(true);
    expect(fsm.getAttempt()?.flaggedQuestions).toContain(0);
    expect(fsm.toggleFlag(0)).toBe(false);
    expect(fsm.getAttempt()?.flaggedQuestions).not.toContain(0);

    expect(fsm.toggleEliminateOption(0, 3)).toBe(true);
    expect(fsm.getAttempt()?.eliminatedOptions[0]).toContain(3);
  });

  it('should grade on 10.00 FE scale and pass when >= 4.00', async () => {
    const onExamSubmitted = vi.fn();
    await fsm.startSession(mockExam, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted,
    });

    fsm.selectAnswer(0, 1);
    fsm.selectAnswer(1, 0);
    fsm.selectAnswer(1, 2);

    const finalAttempt = await fsm.submit();
    expect(fsm.isSubmitted()).toBe(true);
    expect(finalAttempt?.score10).toBe(10);
    expect(finalAttempt?.accuracy).toBe(100);
    expect(finalAttempt?.passed).toBe(true);
    expect(onExamSubmitted).toHaveBeenCalledWith(finalAttempt);
  });
});
