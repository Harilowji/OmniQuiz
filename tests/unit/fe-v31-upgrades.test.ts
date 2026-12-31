// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CodeRenderer } from '../../src/shared/renderers/code';
import { KaTeXRenderer } from '../../src/shared/renderers/katex';
import { sanitizeHtml } from '../../src/shared/security/sanitizer';
import { examView, ExamView } from '../../src/features/study-modes/exam/exam-view';
import { practiceView } from '../../src/features/study-modes/practice/practice-view';
import {
  deduplicateQuestions,
  findDuplicateQuestionGroups,
  normalizeQuestionTextForDedup,
  parseTabularDocument,
  tokenizeExamDocument,
} from '../../workers/document-parser.worker';
import {
  documentParserService,
  mergeParsedExamReports,
} from '../../src/features/parser/document-parser';
import { smartReviewEditor } from '../../src/features/parser/smart-review-editor';
import { LobbyView } from '../../src/features/lobby/lobby-view';
import { sliceOrSampleExam } from '../../src/features/exam-engine/exam-shuffle';
import { examStateMachine } from '../../src/features/exam-engine/exam-state-machine';
import { SM2Algorithm } from '../../src/features/study-modes/flashcard/sm2-algorithm';
import {
  analyticsService,
  applyQuestionMasteryOutcome,
  computeExamMasteryStats,
  createExamWrongQuestionsSession,
  exportExamToQuizletTsv,
  exportExamToTxt,
} from '../../src/features/analytics/analytics-service';
import { localDB } from '../../src/shared/db/dexie-db';
import type {
  Exam,
  ExamAttempt,
  FlashcardItem,
  Question,
  QuestionMasteryRecord,
} from '../../src/shared/types';

function makeQuestion(partial: Partial<Question> & { id: string; text: string }): Question {
  return {
    index: 1,
    type: 'single',
    options: ['Opt A', 'Opt B', 'Opt C', 'Opt D'],
    correctAnswer: [0],
    ...partial,
  };
}

function makeExam(id: string, questions: Question[]): Exam {
  const now = new Date().toISOString();
  return {
    id,
    title: 'PRF192 Mastery Test Bank',
    subject: 'PRF192',
    courseCode: 'PRF192',
    durationMinutes: 60,
    totalQuestions: questions.length,
    createdAt: now,
    updatedAt: now,
    questions: questions.map((q, i) => ({ ...q, index: i + 1 })),
  };
}

describe('OmniQuiz FE v3.1.0 — Upgrade 1: Zero-Dependency IDE Syntax Highlighter', () => {
  it('highlights C preprocessor, types, keywords, numbers, strings, and comments', () => {
    const cCode = [
      '#include <stdio.h>',
      '#define PI 3.14159',
      '// Calculate area of circle',
      'int main() {',
      '    float radius = 5.0;',
      '    printf("Area: %.2f\\n", PI * radius * radius);',
      '    return 0;',
      '}',
    ].join('\n');

    const html = CodeRenderer.renderCodeBlock(cCode, 'c');
    expect(html).toContain('<span class="tok-preprocessor">#include</span>');
    expect(html).toContain('<span class="tok-string">&lt;stdio.h&gt;</span>');
    expect(html).toContain('<span class="tok-preprocessor">#define</span>');
    expect(html).toContain('<span class="tok-number">3.14159</span>');
    expect(html).toContain('<span class="tok-comment">// Calculate area of circle</span>');
    expect(html).toContain('<span class="tok-type">int</span>');
    expect(html).toContain('<span class="tok-type">float</span>');
    expect(html).toContain('<span class="tok-number">5.0</span>');
    expect(html).toContain('<span class="tok-keyword">return</span>');
    expect(html).toContain('<span class="tok-string">&quot;Area: %.2f\\n&quot;</span>');
    // Must stay single-line HTML so parent .q-text white-space: pre-wrap adds zero blank lines
    expect(html).not.toContain('\n');
  });

  it('highlights Java annotations, classes, types, keywords, and multi-line block comments cleanly per line', () => {
    const javaCode = [
      'public class Example {',
      '    @Override',
      '    public String toString() {',
      '        /* Multi-line',
      '           block comment */',
      '        return "Example Object";',
      '    }',
      '}',
    ].join('\n');

    const lines = CodeRenderer.highlightLines(javaCode, 'java');
    expect(lines).toHaveLength(8);
    expect(lines[0]).toContain('<span class="tok-keyword">public</span>');
    expect(lines[0]).toContain('<span class="tok-keyword">class</span>');
    expect(lines[1]).toContain('<span class="tok-preprocessor">@Override</span>');
    expect(lines[2]).toContain('<span class="tok-type">String</span>');
    expect(lines[3]).toContain('<span class="tok-comment">/* Multi-line</span>');
    expect(lines[4]).toContain('<span class="tok-comment">           block comment */</span>');
    expect(lines[5]).toContain('<span class="tok-keyword">return</span>');
    expect(lines[5]).toContain('<span class="tok-string">&quot;Example Object&quot;</span>');
  });

  it('highlights SQL clauses, aggregate functions, strings, numbers, and -- comments', () => {
    const sqlCode = [
      'SELECT COUNT(*) AS total_users',
      'FROM users',
      'INNER JOIN roles ON users.role_id = roles.id',
      "WHERE roles.name = 'Admin'",
      'GROUP BY roles.name',
      'HAVING COUNT(*) > 10',
      'ORDER BY total_users DESC;',
      '-- End of query',
    ].join('\n');

    const html = CodeRenderer.renderCodeBlock(sqlCode, 'sql');
    expect(html).toContain('<span class="tok-sql-clause">SELECT</span>');
    expect(html).toContain('<span class="tok-type">COUNT</span>');
    expect(html).toContain('<span class="tok-sql-clause">INNER</span>');
    expect(html).toContain('<span class="tok-sql-clause">JOIN</span>');
    expect(html).toContain('<span class="tok-sql-clause">HAVING</span>');
    expect(html).toContain('<span class="tok-string">&#039;Admin&#039;</span>');
    expect(html).toContain('<span class="tok-number">10</span>');
    expect(html).toContain('<span class="tok-comment">-- End of query</span>');
  });

  it('highlights Python and TypeScript/JavaScript tokens accurately', () => {
    const py = '@staticmethod\ndef calc(x: int) -> str:\n    # note\n    return f"val={x}"';
    const pyHtml = CodeRenderer.highlightCode(py, 'python');
    expect(pyHtml).toContain('<span class="tok-preprocessor">@staticmethod</span>');
    expect(pyHtml).toContain('<span class="tok-keyword">def</span>');
    expect(pyHtml).toContain('<span class="tok-type">int</span>');
    expect(pyHtml).toContain('<span class="tok-comment"># note</span>');

    const ts = 'export const fn = async (x: number): Promise<string> => `v=${x}`;';
    const tsHtml = CodeRenderer.highlightCode(ts, 'typescript');
    expect(tsHtml).toContain('<span class="tok-keyword">export</span>');
    expect(tsHtml).toContain('<span class="tok-keyword">async</span>');
    expect(tsHtml).toContain('<span class="tok-type">Promise</span>');
    expect(tsHtml).toContain('<span class="tok-string">`v=${x}`</span>');
  });

  it('strictly neutralizes XSS payloads inside code strings, comments, and language tag', () => {
    const xssCode = [
      'char *str = "<script>alert(1)</script>";',
      '// <img src=x onerror=alert(2)> is a potential XSS vector',
      'printf("%s\\n", str);',
    ].join('\n');

    // 1. Valid C language with XSS payload in string & comment: syntax highlighted AND 0 executable DOM nodes
    const renderedC = sanitizeHtml(CodeRenderer.renderCodeBlock(xssCode, 'c'));
    const hostC = document.createElement('div');
    hostC.innerHTML = renderedC;
    expect(hostC.querySelectorAll('script, img, iframe')).toHaveLength(0);
    expect(renderedC).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(renderedC).toContain('tok-string');
    expect(renderedC).toContain('tok-comment');
    hostC.querySelectorAll('*').forEach((el) => {
      expect(el.getAttribute('onerror')).toBeNull();
      expect(el.getAttribute('onclick')).toBeNull();
    });

    // 2. Malicious attribute-breaking language string cannot inject onclick attribute
    const renderedBadLang = sanitizeHtml(CodeRenderer.renderCodeBlock(xssCode, 'c" onclick="alert(9)'));
    const hostBad = document.createElement('div');
    hostBad.innerHTML = renderedBadLang;
    expect(hostBad.querySelectorAll('script, img')).toHaveLength(0);
    const wrap = hostBad.querySelector('.quiz-code-block-wrap');
    expect(wrap?.getAttribute('onclick')).toBeNull();
  });
});

describe('OmniQuiz FE v3.1.0 — Upgrade 2: Smart Deduplication & Multi-File Merge', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('normalizes question stems by stripping numbering, extra whitespace, and punctuation', () => {
    const k1 = normalizeQuestionTextForDedup('Câu 12:   Trong C, từ khóa #define dùng để làm gì?!');
    const k2 = normalizeQuestionTextForDedup('Q45. trong c từ khóa #define dùng để làm gì');
    expect(k1).toBe(k2);
  });

  it('deduplicateQuestions keeps the richer copy (with answer & explanation) regardless of order', () => {
    const qIncomplete = makeQuestion({
      id: 'q_incomplete',
      text: 'Q45.   Which SQL clause filters grouped rows?',
      options: ['WHERE', 'HAVING', 'ORDER BY', 'GROUP BY'],
      correctAnswer: [],
    });

    const qComplete = makeQuestion({
      id: 'q_complete',
      text: 'Câu 12: Which SQL clause filters grouped rows?!',
      options: ['WHERE', 'HAVING', 'ORDER BY', 'GROUP BY'],
      correctAnswer: [1],
      explanation: 'HAVING filters groups created by GROUP BY.',
    });

    const qUnique = makeQuestion({
      id: 'q_unique',
      text: 'Which C header defines printf()?',
      options: ['stdio.h', 'stdlib.h', 'string.h', 'math.h'],
      correctAnswer: [0],
    });

    const res = deduplicateQuestions([qIncomplete, qComplete, qUnique]);
    expect(res.removedCount).toBe(1);
    expect(res.questions).toHaveLength(2);
    expect(res.questions[0]!.id).toBe('q_complete');
    expect(res.questions[0]!.correctAnswer).toEqual([1]);
    expect(res.questions[0]!.explanation).toContain('HAVING');
    expect(res.questions[0]!.index).toBe(1);
    expect(res.questions[1]!.id).toBe('q_unique');
    expect(res.questions[1]!.index).toBe(2);
  });

  it('does NOT conflate two distinct C questions sharing a generic stem when code snippets differ', () => {
    const q1 = makeQuestion({
      id: 'c_1',
      text: 'What is the output of the following C program?',
      codeSnippet: { language: 'c', code: 'int a = 5; printf("%d", a + 1);' },
      correctAnswer: [0],
    });
    const q2 = makeQuestion({
      id: 'c_2',
      text: 'What is the output of the following C program?',
      codeSnippet: { language: 'c', code: 'int a = 10; printf("%d", a * 2);' },
      correctAnswer: [1],
    });

    const res = deduplicateQuestions([q1, q2]);
    expect(res.removedCount).toBe(0);
    expect(res.questions).toHaveLength(2);
  });

  it('merges multiple parsed exam files, detects cross-file duplicates, and supports 1-click removal in SmartReviewEditor', () => {
    const file1Text = `
Question 1: Which header file is required for printf() in C?
A. stdio.h
B. stdlib.h
C. string.h
D. math.h
Answer: A
Explanation: printf is declared in stdio.h.

Question 2: What is the size of char in C?
A. 1 byte
B. 2 bytes
C. 4 bytes
D. 8 bytes
Answer: A
`;

    const file2Text = `
Q 99.   which header file is required for printf() in c
A. stdio.h
B. stdlib.h
C. string.h
D. math.h

Question 2: Which operator gets the memory address of a variable in C?
A. *
B. &
C. ->
D. ::
Answer: B
`;

    const r1 = documentParserService.parseRawTextWithReport(file1Text, 'PRF192_SP25.txt', 'PRF192');
    const r2 = documentParserService.parseRawTextWithReport(file2Text, 'PRF192_SU25.txt', 'PRF192');
    const merged = mergeParsedExamReports([r1, r2]);

    expect(merged.sourceFilesCount).toBe(2);
    expect(merged.exam.courseCode).toBe('PRF192');
    expect(merged.exam.questions).toHaveLength(4);
    expect(merged.duplicateCount).toBe(1);

    const analysis = findDuplicateQuestionGroups(merged.exam.questions);
    expect(analysis.duplicateCount).toBe(1);
    expect(analysis.keptDuplicateOriginals.has(0)).toBe(true); // kept Q1 with Answer + Explanation
    expect(analysis.duplicateIndices.has(2)).toBe(true); // Q3 (from file 2, missing answer) flagged duplicate

    // SmartReviewEditor UI test: tab Trùng lặp (1) & 1-click remove button
    document.body.innerHTML = `<div id="smart-review-modal" style="display:none;"></div>`;
    let savedExam: Exam | null = null;
    smartReviewEditor.open(merged, (ex) => {
      savedExam = ex;
    });

    const dupTab = document.querySelector<HTMLButtonElement>('[data-filter="duplicates"]');
    expect(dupTab?.textContent).toContain('Trùng lặp (1)');

    const btnDedup = document.getElementById('btn-deduplicate-all') as HTMLButtonElement | null;
    expect(btnDedup?.textContent).toContain('Xóa toàn bộ câu trùng (1)');
    btnDedup?.click();

    const confirmBtn = document.getElementById('btn-confirm-smart-review') as HTMLButtonElement | null;
    confirmBtn?.click();

    expect(savedExam).not.toBeNull();
    expect(savedExam!.questions).toHaveLength(3);
    expect(savedExam!.questions[0]!.correctAnswer).toEqual([0]);
    expect(savedExam!.questions[0]!.explanation).toContain('stdio.h');
  });
});

describe('OmniQuiz FE v3.1.0 — Upgrade 3: Mastery %, Auto Wrong Bank, Backup & Exporters', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tracks wrong -> 1st right (still needsReview) -> 2nd consecutive right (auto-cleared & mastered)', () => {
    // 1. Answered wrong
    const s1 = applyQuestionMasteryOutcome(undefined, 'exam_1', 'q1', false, 1000);
    expect(s1.wrongCount).toBe(1);
    expect(s1.correctStreak).toBe(0);
    expect(s1.needsReview).toBe(true);
    expect(s1.mastered).toBe(false);

    // 2. Answered right once -> still needsReview (requires 2 consecutive right!)
    const s2 = applyQuestionMasteryOutcome(s1, 'exam_1', 'q1', true, 2000);
    expect(s2.correctStreak).toBe(1);
    expect(s2.correctCount).toBe(1);
    expect(s2.needsReview).toBe(true);
    expect(s2.mastered).toBe(false);

    // 3. Answered right a second consecutive time -> auto-cleared and mastered!
    const s3 = applyQuestionMasteryOutcome(s2, 'exam_1', 'q1', true, 3000);
    expect(s3.correctStreak).toBe(2);
    expect(s3.correctCount).toBe(2);
    expect(s3.needsReview).toBe(false);
    expect(s3.mastered).toBe(true);

    // 4. If missed again later -> streak resets & re-enters wrong bank
    const s4 = applyQuestionMasteryOutcome(s3, 'exam_1', 'q1', false, 4000);
    expect(s4.wrongCount).toBe(2);
    expect(s4.correctStreak).toBe(0);
    expect(s4.needsReview).toBe(true);
    expect(s4.mastered).toBe(false);
  });

  it('computes Mastery % accurately and updates parent exam when clearing wrong questions in a retry session', async () => {
    const q1 = makeQuestion({ id: 'q1', text: 'Q1', correctAnswer: [0] });
    const q2 = makeQuestion({ id: 'q2', text: 'Q2', correctAnswer: [1] });
    const q3 = makeQuestion({ id: 'q3', text: 'Q3', correctAnswer: [2] });
    const q4 = makeQuestion({ id: 'q4', text: 'Q4', correctAnswer: [3] });
    const exam = makeExam('prf_mastery_1', [q1, q2, q3, q4]);

    // In-memory mastery store backing localDB methods
    const store = new Map<string, QuestionMasteryRecord>();
    vi.spyOn(localDB, 'getQuestionMasteryByExam').mockImplementation(async (examId) =>
      Array.from(store.values()).filter((r) => r.examId === examId)
    );
    vi.spyOn(localDB, 'getAllQuestionMastery').mockImplementation(async () => Array.from(store.values()));
    vi.spyOn(localDB, 'bulkPutQuestionMastery').mockImplementation(async (records) => {
      for (const r of records) store.set(r.id, r);
    });
    vi.spyOn(localDB, 'getExamById').mockImplementation(async (id) => (id === exam.id ? exam : undefined));

    // Attempt 1: Q1 right, Q2 wrong, Q3 right, Q4 unanswered
    const att1: ExamAttempt = {
      id: 'att_1',
      examId: exam.id,
      examTitle: exam.title,
      mode: 'exam',
      startedAt: 1000,
      submittedAt: 2000,
      timeRemainingSeconds: 3000,
      totalDurationSeconds: 3600,
      answers: { 0: [0], 1: [0], 2: [2] },
      flaggedQuestions: [],
      eliminatedOptions: {},
      isCompleted: true,
      timeSpentPerQuestion: {},
    };

    const stats1 = await analyticsService.recordAttemptMastery(exam, att1);
    expect(stats1.masteredCount).toBe(2); // Q1, Q3
    expect(stats1.masteryPercent).toBe(50);
    expect(stats1.wrongQuestionIds).toEqual(['q2']);
    expect(stats1.wrongCount).toBe(1);

    // Build 1-click wrong-question session linked to sourceExamId
    const wrongSession = createExamWrongQuestionsSession(exam, stats1.wrongQuestionIds);
    expect(wrongSession).not.toBeNull();
    expect(wrongSession!.sourceExamId).toBe(exam.id);
    expect(wrongSession!.questions).toHaveLength(1);
    expect(wrongSession!.questions[0]!.id).toBe('q2');

    // Retry Attempt 1: answer Q2 right once -> still needsReview (streak 1/2)
    const retryAtt1: ExamAttempt = {
      ...att1,
      id: 'att_retry_1',
      examId: wrongSession!.id,
      answers: { 0: [1] },
      submittedAt: 3000,
    };
    const statsAfterRetry1 = await analyticsService.recordAttemptMastery(wrongSession!, retryAtt1);
    expect(statsAfterRetry1.wrongCount).toBe(1);
    expect(statsAfterRetry1.masteredCount).toBe(2);

    // Retry Attempt 2: answer Q2 right second consecutive time -> auto-cleared, Mastery rises to 3/4 (75%)!
    const retryAtt2: ExamAttempt = {
      ...retryAtt1,
      id: 'att_retry_2',
      submittedAt: 4000,
    };
    const statsAfterRetry2 = await analyticsService.recordAttemptMastery(wrongSession!, retryAtt2);
    expect(statsAfterRetry2.wrongCount).toBe(0);
    expect(statsAfterRetry2.wrongQuestionIds).toEqual([]);
    expect(statsAfterRetry2.masteredCount).toBe(3);
    expect(statsAfterRetry2.masteryPercent).toBe(75);

    const directStats = computeExamMasteryStats(exam, Array.from(store.values()));
    expect(directStats.masteryPercent).toBe(75);
  });

  it('exports & imports full JSON backup (exams + attempts + flashcards + questionMastery)', async () => {
    const exam = makeExam('backup_exam_1', [makeQuestion({ id: 'bq1', text: 'Backup Q1', correctAnswer: [2] })]);
    const masteryRec: QuestionMasteryRecord = {
      id: 'backup_exam_1::bq1',
      examId: 'backup_exam_1',
      questionId: 'bq1',
      correctStreak: 2,
      wrongCount: 1,
      correctCount: 2,
      needsReview: false,
      mastered: true,
      lastAttemptedAt: 5000,
    };

    vi.spyOn(localDB.exams, 'toArray').mockResolvedValue([exam]);
    vi.spyOn(localDB.attempts, 'toArray').mockResolvedValue([]);
    vi.spyOn(localDB.flashcards, 'toArray').mockResolvedValue([]);
    vi.spyOn(localDB.questionMastery, 'toArray').mockResolvedValue([masteryRec]);

    const json = await localDB.exportBackup();
    const parsed = JSON.parse(json);
    expect(parsed.app).toBe('OmniQuiz FE');
    expect(parsed.exams).toHaveLength(1);
    expect(parsed.questionMastery).toHaveLength(1);
    expect(parsed.questionMastery[0].mastered).toBe(true);

    const putExams = vi.spyOn(localDB.exams, 'bulkPut').mockResolvedValue('ok' as never);
    const putAttempts = vi.spyOn(localDB.attempts, 'bulkPut').mockResolvedValue('ok' as never);
    const putFlashcards = vi.spyOn(localDB.flashcards, 'bulkPut').mockResolvedValue('ok' as never);
    const putMastery = vi.spyOn(localDB.questionMastery, 'bulkPut').mockResolvedValue('ok' as never);

    const importRes = await localDB.importBackup(json);
    expect(importRes.success).toBe(true);
    expect(importRes.count).toBe(2); // 1 exam + 1 mastery record
    expect(putExams).toHaveBeenCalledTimes(1);
    expect(putAttempts).toHaveBeenCalledTimes(1);
    expect(putFlashcards).toHaveBeenCalledTimes(1);
    expect(putMastery).toHaveBeenCalledWith([masteryRec]);
  });

  it('exports cleaned Exam to .TXT (round-trip parseable) and clean 2-column Quizlet .TSV', () => {
    const exam = makeExam('exp_1', [
      makeQuestion({
        id: 'eq1',
        text: 'Select two valid C types: (Choose 2 answers)',
        type: 'multiple',
        options: ['int', 'string', 'double', 'boolean', 'char'],
        correctAnswer: [0, 2],
        expectedAnswerCount: 2,
        explanation: 'int and double are built-in C types.',
      }),
      makeQuestion({
        id: 'eq2',
        text: 'What does SQL HAVING filter?',
        options: ['Individual rows', 'Grouped rows', 'Table schemas', 'Indexes'],
        correctAnswer: [1],
      }),
    ]);

    const txt = exportExamToTxt(exam);
    expect(txt).toContain('[TITLE]: PRF192 Mastery Test Bank');
    expect(txt).toContain('[COURSE]: PRF192');
    expect(txt).toContain('*A. int');
    expect(txt).toContain('*C. double');
    expect(txt).toContain('Answer: A, C');

    // Round-trip verify with parser!
    const reparsed = tokenizeExamDocument(txt, 'exported.txt');
    expect(reparsed.questions).toHaveLength(2);
    expect(reparsed.questions[0]!.correctAnswer).toEqual([0, 2]);
    expect(reparsed.questions[1]!.correctAnswer).toEqual([1]);

    const tsv = exportExamToQuizletTsv(exam);
    const lines = tsv.trim().split('\n');
    expect(lines).toHaveLength(2);
    lines.forEach((line) => {
      const cols = line.split('\t');
      expect(cols).toHaveLength(2);
      expect(cols[0]!.length).toBeGreaterThan(10);
      expect(cols[1]!.length).toBeGreaterThan(3);
    });
    expect(lines[0]).toContain('A. int; C. double');
    expect(lines[1]).toContain('B. Grouped rows');
  });
});

describe('OmniQuiz FE v3.1.1 — Polish: Inline Backtick Code, Streamlined Headers & Missing-Answer Guard', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders inline backticks (`GROUP BY`, `printf("%d", x)`) cleanly alongside fenced code blocks', () => {
    const input = [
      'Which SQL clause filters rows after `GROUP BY`? Compare with `printf("%d", x);`.',
      '```js',
      'const msg = `template ${val}`;',
      '```',
    ].join('\n');

    const rendered = sanitizeHtml(KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(input)));
    const host = document.createElement('div');
    host.innerHTML = rendered;

    const inlineCodes = Array.from(host.querySelectorAll('code.inline-code')).map((el) => el.textContent);
    expect(inlineCodes).toEqual(['GROUP BY', 'printf("%d", x);']);
    // Fenced JS template literal inside ```js``` must NOT be mangled into .inline-code
    expect(host.querySelector('.quiz-code-block-wrap')?.textContent).toContain('`template ${val}`');
  });

  it('neutralizes XSS payloads inside inline backticks (`<img onerror=alert(1)>`, `<script>`)', () => {
    const input = 'Inspect `<img src=x onerror=alert(1)>` and `<script>alert(2)</script>` safely.';
    const rendered = sanitizeHtml(KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(input)));
    const host = document.createElement('div');
    host.innerHTML = rendered;

    expect(host.querySelectorAll('img, script, iframe')).toHaveLength(0);
    host.querySelectorAll('*').forEach((el) => {
      expect(el.getAttribute('onerror')).toBeNull();
      expect(el.getAttribute('onclick')).toBeNull();
    });
    const inlineCodes = Array.from(host.querySelectorAll('code.inline-code')).map((el) => el.textContent);
    expect(inlineCodes).toEqual(['<img src=x onerror=alert(1)>', '<script>alert(2)</script>']);
  });

  it('preserves KaTeX inline $x^2$ and display $$\\frac{a}{b}$$ math while protecting literal $ inside inline code', () => {
    const input =
      'Given $x^2 + y^2 = r^2$ and $$\\frac{a}{b}$$, check shell vars `$HOME` and `$PATH` with `GROUP BY`.';
    const rendered = sanitizeHtml(KaTeXRenderer.renderTextWithMath(CodeRenderer.parseMarkdownCodeBlocks(input)));
    const host = document.createElement('div');
    host.innerHTML = rendered;

    expect(host.querySelectorAll('.katex-inline-wrapper')).toHaveLength(1);
    expect(host.querySelectorAll('.katex-block-wrapper')).toHaveLength(1);
    const inlineCodes = Array.from(host.querySelectorAll('code.inline-code')).map((el) => el.textContent);
    expect(inlineCodes).toEqual(['$HOME', '$PATH', 'GROUP BY']);
  });

  it('renders streamlined EOS & Practice topbars with zero duplicate Finish, Flag, or Answered controls', () => {
    const exam = makeExam('polish_hdr_1', [
      makeQuestion({
        id: 'ph1',
        text: 'Which clause works after `GROUP BY`?',
        options: ['WHERE', 'HAVING', 'ORDER BY', 'TOP'],
        correctAnswer: [1],
      }),
    ]);

    document.body.innerHTML = `<div id="exam-container"></div><div id="practice-container"></div>`;

    examView.init(exam, 'exam-container', { layoutMode: 'single' });
    const examTopbar = document.querySelector('#exam-container .eos-topbar');
    expect(examTopbar).not.toBeNull();
    expect(examTopbar?.querySelector('#btn-eos-topbar-finish')).toBeNull();
    expect(examTopbar?.querySelector('#btn-eos-topbar-flag')).toBeNull();
    expect(examTopbar?.querySelector('#eos-topbar-progress')).toBeNull();
    expect(examTopbar?.querySelector('#btn-eos-font-dec')).not.toBeNull();
    expect(examTopbar?.querySelector('#btn-eos-font-inc')).not.toBeNull();
    expect(examTopbar?.querySelector('#btn-eos-toggle-layout')).not.toBeNull();
    // Single Flag button remains cleanly on the question card itself
    expect(document.querySelectorAll('#exam-container .flag-btn')).toHaveLength(1);
    // Inline code rendered inside question stem
    expect(document.querySelector('#exam-container code.inline-code')?.textContent).toBe('GROUP BY');

    practiceView.init(exam, 'practice-container');
    const practiceTopbar = document.querySelector('#practice-container .eos-topbar');
    expect(practiceTopbar).not.toBeNull();
    expect(practiceTopbar?.querySelector('#btn-practice-finish')).toBeNull();
    expect(practiceTopbar?.querySelector('#btn-practice-font-dec')).not.toBeNull();
    expect(practiceTopbar?.querySelector('#btn-practice-layout')).not.toBeNull();
    expect(document.querySelectorAll('#practice-container .flag-btn')).toHaveLength(1);
  });

  it('shows missing-answer save label and confirmation prompt in SmartReviewEditor when answers are missing', () => {
    const rawMissing = `
Question 1: Which header declares printf()?
A. stdio.h
B. stdlib.h
C. string.h
D. math.h
Answer: A

Question 2: What is the size of char?
A. 1 byte
B. 2 bytes
C. 4 bytes
D. 8 bytes
`;
    const report = documentParserService.parseRawTextWithReport(rawMissing, 'PRF192 Missing Test', 'PRF192');
    document.body.innerHTML = `<div id="smart-review-modal" style="display:none;"></div>`;

    const onConfirm = vi.fn();
    smartReviewEditor.open(report, onConfirm);

    const saveBtn = document.getElementById('btn-confirm-smart-review') as HTMLButtonElement | null;
    expect(saveBtn?.textContent).toContain('Lưu (còn 1 câu thiếu đáp án)');

    // Reject confirm -> must NOT save
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    saveBtn?.click();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    // Accept confirm -> saves cleanly
    confirmSpy.mockReturnValueOnce(true);
    saveBtn?.click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('OmniQuiz FE v3.1.2 — Deep Audit & Hardening Regressions', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('exportBackup emits version: 5 and importBackup rejects garbage JSON, bad arrays, and invalid syntax', async () => {
    vi.spyOn(localDB.exams, 'toArray').mockResolvedValue([]);
    vi.spyOn(localDB.attempts, 'toArray').mockResolvedValue([]);
    vi.spyOn(localDB.flashcards, 'toArray').mockResolvedValue([]);
    vi.spyOn(localDB.questionMastery, 'toArray').mockResolvedValue([]);

    const exported = JSON.parse(await localDB.exportBackup());
    expect(exported.version).toBe(5);

    const putExams = vi.spyOn(localDB.exams, 'bulkPut').mockResolvedValue('ok' as never);
    const putAttempts = vi.spyOn(localDB.attempts, 'bulkPut').mockResolvedValue('ok' as never);
    const putFlashcards = vi.spyOn(localDB.flashcards, 'bulkPut').mockResolvedValue('ok' as never);
    const putMastery = vi.spyOn(localDB.questionMastery, 'bulkPut').mockResolvedValue('ok' as never);
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {});

    // 1. package.json-like garbage object
    const rPkg = await localDB.importBackup(JSON.stringify({ name: 'omniquiz-fe', version: '3.1.2' }));
    expect(rPkg).toEqual({ success: false, count: 0 });

    // 2. Top-level array
    const rArr = await localDB.importBackup(JSON.stringify([1, 2, 3]));
    expect(rArr).toEqual({ success: false, count: 0 });

    // 3. Corrupt JSON syntax
    const rBadSyntax = await localDB.importBackup('{ broken json');
    expect(rBadSyntax).toEqual({ success: false, count: 0 });

    // 4. Corrupted element arrays (missing id / title / questions)
    const rCorruptItems = await localDB.importBackup(
      JSON.stringify({
        version: 5,
        exams: [{ id: '', title: 'Missing ID', questions: [] }, { id: 'e1', title: 'No Qs' }, null],
        attempts: [{}, { id: '   ' }],
        flashcards: [{ foo: 'bar' }],
        questionMastery: [42],
      })
    );
    expect(rCorruptItems).toEqual({ success: false, count: 0 });
    expect(putExams).not.toHaveBeenCalled();
    expect(putAttempts).not.toHaveBeenCalled();
    expect(putFlashcards).not.toHaveBeenCalled();
    expect(putMastery).not.toHaveBeenCalled();

    // 5. UTF-8 BOM prefixed mixed backup: keeps only valid items
    const validExam = makeExam('valid_bom_1', [makeQuestion({ id: 'q1', text: 'Valid Q1' })]);
    const rBomMixed = await localDB.importBackup(
      '\uFEFF' +
        JSON.stringify({
          version: 5,
          exams: [{ bad: true }, validExam],
          attempts: [{ bad: 1 }, { id: 'att_valid_1' }],
        })
    );
    expect(rBomMixed).toEqual({ success: true, count: 2 });
    expect(putExams).toHaveBeenCalledWith([validExam]);
    expect(putAttempts).toHaveBeenCalledWith([{ id: 'att_valid_1' }]);
    consoleErr.mockRestore();
  });

  it('deleteExam cleans up activeSession when the deleted exam matches the active checkpoint', async () => {
    const delExamSpy = vi.spyOn(localDB.exams, 'delete').mockResolvedValue(undefined);
    const delWhere = { equals: vi.fn().mockReturnValue({ delete: vi.fn().mockResolvedValue(0) }) };
    vi.spyOn(localDB.attempts, 'where').mockReturnValue(delWhere as never);
    vi.spyOn(localDB.questionMastery, 'where').mockReturnValue(delWhere as never);

    const activeExam = makeExam('exam_to_delete', [makeQuestion({ id: 'q1', text: 'Q1' })]);
    vi.spyOn(localDB.activeSession, 'get').mockResolvedValue({
      id: 'current_active_session',
      exam: activeExam,
      attempt: {
        id: 'att_1',
        examId: activeExam.id,
        examTitle: activeExam.title,
        mode: 'exam',
        startedAt: Date.now(),
        timeRemainingSeconds: 3500,
        totalDurationSeconds: 3600,
        answers: {},
        flaggedQuestions: [],
        eliminatedOptions: {},
        isCompleted: false,
        timeSpentPerQuestion: {},
      },
      savedAt: Date.now(),
    });
    const clearSpy = vi.spyOn(localDB, 'clearActiveSession').mockResolvedValue(undefined);

    await localDB.deleteExam('exam_to_delete');
    expect(delExamSpy).toHaveBeenCalledWith('exam_to_delete');
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it('deduplicateQuestions keeps distinct questions sharing a stem when code operators or options differ', () => {
    // 1. Same generic stem, code differs only in operator (+ vs -)
    const cAdd = makeQuestion({
      id: 'c_add',
      text: 'What is the output?',
      codeSnippet: { language: 'c', code: 'int a = 5; printf("%d", a + 1);' },
      options: ['4', '5', '6', '7'],
      correctAnswer: [2],
    });
    const cSub = makeQuestion({
      id: 'c_sub',
      text: 'What is the output?',
      codeSnippet: { language: 'c', code: 'int a = 5; printf("%d", a - 1);' },
      options: ['4', '5', '6', '7'],
      correctAnswer: [0],
    });

    // 2. Identical non-generic stem (>45 chars), completely different options
    const optSet1 = makeQuestion({
      id: 'sql_1',
      text: 'Which of the following statements about SQL relational keys is TRUE?',
      options: ['PRIMARY KEY allows NULL', 'PRIMARY KEY enforces uniqueness', 'FOREIGN KEY cannot be NULL', 'UNIQUE allows duplicates'],
      correctAnswer: [1],
    });
    const optSet2 = makeQuestion({
      id: 'sql_2',
      text: 'Which of the following statements about SQL relational keys is TRUE?',
      options: ['A table can have multiple FOREIGN KEYs', 'Views always store physical rows', 'TRUNCATE fires DELETE triggers', 'GROUP BY runs before WHERE'],
      correctAnswer: [0],
    });

    const res = deduplicateQuestions([cAdd, cSub, optSet1, optSet2]);
    expect(res.removedCount).toBe(0);
    expect(res.questions).toHaveLength(4);
  });

  it('parseTabularDocument handles Windows CRLF and UTF-8 BOM headers accurately', () => {
    const bomCrlfCsv =
      '\uFEFFQuestion,A,B,C,D,Answer,Explanation\r\n' +
      '"What is 7 / 2 in C?",3,3.5,4,0,A,"Integer division truncates fractional part."\r\n' +
      '"Choose 2 SQL clauses",WHERE,HAVING,PRINT,SCANF,"A, B","WHERE and HAVING are SQL clauses."\r\n';

    const parsed = parseTabularDocument(bomCrlfCsv, 'excel_bom.csv', 'csv', 'DBI202');
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.questions[0]!.text).toContain('7 / 2');
    expect(parsed.questions[0]!.correctAnswer).toEqual([0]);
    expect(parsed.questions[1]!.correctAnswer).toEqual([0, 1]);
    expect(parsed.questions[1]!.type).toBe('multiple');
  });

  it('CodeRenderer.parseMarkdownCodeBlocks renders Windows CRLF fenced blocks properly', () => {
    const crlfMarkdown = 'Output?\r\n```c\r\nint x = 1;\r\nprintf("%d", x);\r\n```';
    const html = CodeRenderer.parseMarkdownCodeBlocks(crlfMarkdown);
    expect(html).toContain('class="quiz-code-block-wrap"');
    expect(html).toContain('data-lang="c"');
    expect(html).toContain('<span class="tok-type">int</span>');
  });

  it('documentParserService.parseFileWithReport rejects 0-byte files and corrupt JSON cleanly', async () => {
    const emptyFile = new File([], 'empty.txt', { type: 'text/plain' });
    await expect(documentParserService.parseFileWithReport(emptyFile)).rejects.toThrow(/0 byte/i);

    const corruptJsonFile = new File(['{ bad json'], 'broken.json', { type: 'application/json' });
    await expect(documentParserService.parseFileWithReport(corruptJsonFile)).rejects.toThrow(/JSON/i);
  });

  it('examView.renderReviewMode renders review cards even without prior examView.init (Practice -> Review)', () => {
    document.body.innerHTML = `<div id="exam-container"></div>`;
    const freshView = new ExamView();
    const exam = makeExam('practice_review_exam', [
      makeQuestion({ id: 'pr1', text: 'Practice Q1', correctAnswer: [1] }),
      makeQuestion({ id: 'pr2', text: 'Practice Q2', correctAnswer: [2] }),
    ]);
    const attempt: ExamAttempt = {
      id: 'att_pr',
      examId: exam.id,
      examTitle: exam.title,
      mode: 'practice',
      startedAt: 1000,
      submittedAt: 2000,
      timeRemainingSeconds: 0,
      totalDurationSeconds: 0,
      answers: { 0: [1], 1: [0] },
      flaggedQuestions: [],
      eliminatedOptions: {},
      isCompleted: true,
      timeSpentPerQuestion: {},
    };

    freshView.renderReviewMode(attempt, 'exam-container', 'all', exam);
    const cards = document.querySelectorAll('#exam-container .review-mode-card');
    expect(cards).toHaveLength(2);
    expect(document.getElementById('exam-container')?.textContent).toContain('Practice Q1');
  });

  it('LobbyView binds export-dropdown document listeners once and auto-closes on outside click / Escape', () => {
    document.body.innerHTML = `
      <details class="export-dropdown" open>
        <summary>Xuất ▾</summary>
        <div>Menu</div>
      </details>
      <div id="outside-area">Outside</div>
    `;
    const addSpy = vi.spyOn(document, 'addEventListener');
    const lobby = new LobbyView();
    const noop = {
      onPasteTextSubmitted: () => {},
      onSampleSelected: () => {},
      onOpenExam: () => {},
      onEditExam: () => {},
      onOpenStudioNew: () => {},
    };

    lobby.init(noop);
    const countAfterFirst = addSpy.mock.calls.length;
    lobby.init(noop);
    lobby.init(noop);
    expect(addSpy.mock.calls.length).toBe(countAfterFirst);

    const details = document.querySelector<HTMLDetailsElement>('.export-dropdown')!;
    expect(details.open).toBe(true);
    document.getElementById('outside-area')!.click();
    expect(details.open).toBe(false);

    details.setAttribute('open', '');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(details.open).toBe(false);
  });

  it('hardens 0-question exams, SM2 NaN recovery, and SmartReviewEditor last-question guard', async () => {
    // 1. sliceOrSampleExam on 0-question exam
    const emptyExam = makeExam('empty_0', []);
    const sliced = sliceOrSampleExam(emptyExam, { selectionMode: 'random', randomCount: 10 });
    expect(sliced.questions).toHaveLength(0);
    expect(sliced.totalQuestions).toBe(0);

    // 2. examStateMachine.startSession rejects 0-question exam
    await expect(
      examStateMachine.startSession(emptyExam, 'exam', {
        onStateChange: () => {},
        onTimerTick: () => {},
        onAnswerChange: () => {},
        onAutoSaved: () => {},
        onExamSubmitted: () => {},
      })
    ).rejects.toThrow();

    // 3. SM2Algorithm recovers cleanly from NaN / Infinity values
    const badCard: FlashcardItem = {
      id: 'fc_bad',
      questionId: 'q1',
      front: 'F',
      back: 'B',
      repetitions: Number.NaN,
      interval: Number.POSITIVE_INFINITY,
      easeFactor: Number.NaN,
      dueDate: 0,
      history: [],
    };
    const sm2 = SM2Algorithm.calculate(badCard, 4, 1_000_000);
    expect(Number.isFinite(sm2.interval)).toBe(true);
    expect(Number.isFinite(sm2.easeFactor)).toBe(true);
    expect(Number.isFinite(sm2.dueDate)).toBe(true);
    expect(sm2.repetitions).toBe(1);

    // 4. SmartReviewEditor refuses deleting the last remaining question
    document.body.innerHTML = `<div id="smart-review-modal" style="display:none;"></div>`;
    const oneQReport = documentParserService.parseRawTextWithReport(
      'Question 1: Only Q?\nA. Yes\nB. No\nAnswer: A',
      'OneQ.txt',
      'PRF192'
    );
    smartReviewEditor.open(oneQReport, () => {});
    smartReviewEditor.deleteQuestion(1);
    expect(document.querySelectorAll('.review-question-card')).toHaveLength(1);
  });

  it('css/exam-mode.css adds 84px bottom clearance on mobile so FAB does not overlap Next button', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'css', 'exam-mode.css'), 'utf-8');
    const mobileIdx = css.indexOf('@media (max-width: 768px)');
    expect(mobileIdx).toBeGreaterThan(-1);
    const mobileBlock = css.slice(mobileIdx, mobileIdx + 400);
    expect(mobileBlock).toContain('#exam-container');
    expect(mobileBlock).toContain('#practice-container');
    expect(mobileBlock).toContain('padding-bottom: 84px');
  });
});
