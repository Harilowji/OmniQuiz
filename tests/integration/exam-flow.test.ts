import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ExamStateMachine } from '../../src/features/exam-engine/exam-state-machine';
import {
  analyticsService,
  createWrongQuestionsRetryExam,
} from '../../src/features/analytics/analytics-service';
import { localDB } from '../../src/shared/db/dexie-db';
import { getSampleExamByKey } from '../../src/shared/sample-banks';

if (typeof window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}

describe('Integration Test: FPT FE Sample Exam Lifecycle & 10-Point Grading', () => {
  let fsm: ExamStateMachine;

  beforeEach(() => {
    vi.spyOn(localDB, 'saveActiveSession').mockResolvedValue();
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_fe_1');
    fsm = new ExamStateMachine();
  });

  afterEach(() => {
    fsm.reset();
    vi.restoreAllMocks();
  });

  it('executes full PRF192 exam lifecycle, grades on FE 10-point scale, and builds wrong retry exam', async () => {
    const exam = await getSampleExamByKey('fe_sample_prf192');
    expect(exam).toBeDefined();
    expect(exam!.questions).toHaveLength(15);

    await fsm.startSession(exam!, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    // Answer first 9 questions correctly, Q10 wrong, leave Q11-Q15 unanswered
    for (let i = 0; i < 9; i++) {
      for (const ans of exam!.questions[i]!.correctAnswer) {
        fsm.selectAnswer(i, ans);
      }
    }
    // Wrong answer on Q10 (index 9: correct is [2], pick 0)
    fsm.selectAnswer(9, 0);

    const attempt = await fsm.submit();
    expect(attempt).not.toBeNull();
    expect(attempt!.isCompleted).toBe(true);

    const summary = analyticsService.generateReport(exam!, attempt!);
    expect(summary.totalQuestions).toBe(15);
    expect(summary.correctCount).toBe(9);
    expect(summary.wrongCount).toBe(1);
    expect(summary.unansweredCount).toBe(5);
    expect(summary.score10).toBe(6.0);
    expect(summary.passed).toBe(true);
    expect(summary.safePass).toBe(true);

    const retryExam = createWrongQuestionsRetryExam(exam!, attempt!, true);
    expect(retryExam).not.toBeNull();
    expect(retryExam!.questions).toHaveLength(6); // 1 wrong + 5 unanswered
    expect(retryExam!.questions[0]!.codeSnippet?.code).toContain('int f(int n)');
  });
});
