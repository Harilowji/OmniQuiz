// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { documentParserService } from '../../src/features/parser/document-parser';
import { smartReviewEditor } from '../../src/features/parser/smart-review-editor';
import { sliceOrSampleExam } from '../../src/features/exam-engine/exam-shuffle';
import { ExamStateMachine } from '../../src/features/exam-engine/exam-state-machine';
import { examView } from '../../src/features/study-modes/exam/exam-view';
import {
  analyticsService,
  createWrongQuestionsRetryExam,
} from '../../src/features/analytics/analytics-service';
import { showResultsModal } from '../../src/app/results-modal';
import { localDB } from '../../src/shared/db/dexie-db';
import type { Exam } from '../../src/shared/types';

describe('Phase 5 — End-to-End FPT FE Flow (Paste -> SmartReview -> EOS -> Grade -> Retry Wrong)', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="smart-review-modal" style="display:none;"></div>
      <div id="exam-container"></div>
      <div id="summary-modal" style="display:none;">
        <h2 id="modal-title"></h2>
        <p id="modal-subtitle"></p>
        <div id="modal-fe-status-badge"></div>
        <div class="score-circle"><div id="modal-score"></div></div>
        <div id="modal-accuracy-meta"></div>
        <div id="modal-correct"></div>
        <div id="modal-incorrect"></div>
        <div id="modal-unattempted"></div>
        <div id="modal-pacing"></div>
        <button id="btn-modal-retry-wrong"></button>
        <button id="btn-modal-retry-flagged"></button>
        <button id="txt-modal-review"></button>
        <button id="txt-modal-new-quiz"></button>
      </div>
    `;
    vi.spyOn(localDB, 'saveActiveSession').mockResolvedValue();
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('e2e_att_1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('completes paste -> missing-answer review & quick-key fix -> subset -> EOS single view -> PASS/FAIL -> retry wrong', async () => {
    const pastedText = `
Question 1: What is the output of printf("%d", 5 / 2);?
A. 2.5
B. 2
C. 3
D. 0

Question 2: Which two are valid C loop keywords? (Choose 2 answers)
A. for
B. foreach
C. while
D. repeat
E. until
F. loop

Question 3: Which SQL clause sorts results?
A. GROUP BY
B. WHERE
C. ORDER BY
D. HAVING
Answer: C
`;

    // 1. Parse raw text
    const report = documentParserService.parseRawTextWithReport(pastedText, 'PRF192 Mini Source', 'PRF192');
    expect(report.exam.questions).toHaveLength(3);
    expect(report.exam.questions[0]!.correctAnswer).toEqual([]); // no fallback to A!
    expect(report.exam.questions[1]!.correctAnswer).toEqual([]);
    expect(report.warnings.filter((w) => w.type === 'missing_answer')).toHaveLength(2);

    // 2. SmartReviewEditor fixes missing answers via Quick Key Import (1B 2AC)
    let confirmedExam: Exam | null = null;
    smartReviewEditor.open(report, (updated) => {
      confirmedExam = updated;
    });
    const assigned = smartReviewEditor.applyQuickKeyString('1B 2AC');
    expect(assigned).toBe(2);

    const confirmBtn = document.getElementById('btn-confirm-smart-review') as HTMLButtonElement;
    confirmBtn.click();
    expect(confirmedExam).not.toBeNull();
    expect(confirmedExam!.questions[0]!.correctAnswer).toEqual([1]);
    expect(confirmedExam!.questions[1]!.correctAnswer).toEqual([0, 2]);
    expect(confirmedExam!.questions[1]!.type).toBe('multiple');

    // 3. Slice / keep 3 questions and start EOS Mode (1 question / screen)
    const prepared = sliceOrSampleExam(confirmedExam!, {
      selectionMode: 'all',
      shuffleQuestions: false,
      shuffleOptions: false,
    });

    const fsm = new ExamStateMachine();
    await fsm.startSession(prepared, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    examView.init(prepared, 'exam-container', { layoutMode: 'single' });
    expect(examView.getLayoutMode()).toBe('single');
    expect(document.querySelectorAll('#exam-container .question-block')).toHaveLength(1);

    // Answer Q1 right (B=1), Q2 partial (only A=0 => wrong under strict FE!), Q3 right (C=2)
    fsm.selectAnswer(0, 1);
    fsm.selectAnswer(1, 0); // missing C=2 -> strict 0 pts!
    fsm.selectAnswer(2, 2);
    fsm.toggleFlag(1);

    const attempt = await fsm.submit();
    expect(attempt).not.toBeNull();

    const summary = analyticsService.generateReport(prepared, attempt!);
    expect(summary.correctCount).toBe(2);
    expect(summary.wrongCount).toBe(1);
    expect(summary.score10).toBe(6.67);
    expect(summary.passed).toBe(true);

    // 4. Render Results Modal & verify Retry Wrong button triggers 1-question retry exam
    let retriedExam: Exam | null = null;
    showResultsModal(summary, {
      onRetryWrong: () => {
        retriedExam = createWrongQuestionsRetryExam(prepared, attempt!);
      },
    });

    expect(document.getElementById('modal-score')?.textContent).toBe('6.67');
    expect(document.getElementById('modal-fe-status-badge')?.textContent).toContain('PASS FE');

    const retryBtn = document.getElementById('btn-modal-retry-wrong') as HTMLButtonElement;
    expect(retryBtn.textContent).toContain('1 câu');
    retryBtn.click();

    expect(retriedExam).not.toBeNull();
    expect(retriedExam!.questions).toHaveLength(1);
    expect(retriedExam!.questions[0]!.correctAnswer).toEqual([0, 2]);

    fsm.reset();
  });
});
