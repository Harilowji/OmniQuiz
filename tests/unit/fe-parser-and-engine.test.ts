import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  tokenizeExamDocument,
  parseTabularDocument,
  parsePdfBuffer,
  stripPdfNoiseLines,
} from '../../workers/document-parser.worker';
import { parseQuickAnswerKey } from '../../src/features/editor/question-studio';
import { sliceOrSampleExam, shuffleQuestionOptions } from '../../src/features/exam-engine/exam-shuffle';
import {
  analyticsService,
  computeFeScore10,
  isQuestionCorrect,
  createWrongQuestionsRetryExam,
  createFlaggedQuestionsRetryExam,
} from '../../src/features/analytics/analytics-service';
import { sanitizeHtml } from '../../src/shared/security/sanitizer';
import type { Exam, ExamAttempt, Question } from '../../src/shared/types';

function makeSyntheticExam(count: number): Exam {
  const now = new Date().toISOString();
  const questions: Question[] = Array.from({ length: count }, (_, idx) => ({
    id: `syn_q_${idx + 1}`,
    index: idx + 1,
    text: `Question ${idx + 1}: Sample FE question ${idx + 1}`,
    type: idx % 5 === 0 ? 'multiple' : 'single',
    options: ['Opt A', 'Opt B', 'Opt C', 'Opt D', 'Opt E', 'Opt F'],
    correctAnswer: idx % 5 === 0 ? [0, 3, 5] : [idx % 6],
    expectedAnswerCount: idx % 5 === 0 ? 3 : undefined,
    imageUrl: idx === 1 ? 'data:image/png;base64,iVBORw0KGgo=' : undefined,
    codeSnippet:
      idx === 1 ? { language: 'c', code: '#include <stdio.h>\nint main() { return 0; }' } : undefined,
    explanation: `Explanation for Q${idx + 1}`,
  }));

  return {
    id: 'syn_bank_300',
    title: 'PRF192 Full Bank',
    subject: 'PRF192',
    courseCode: 'PRF192',
    durationMinutes: 60,
    totalQuestions: count,
    createdAt: now,
    updatedAt: now,
    questions,
  };
}

describe('Phase 5.1 — FPT FE Parser Comprehensive Suite', () => {
  it('parses 5–6 options (A–F), Choose 2–3 answers, inline "Answer: A, D, F" and "=> E"', () => {
    const raw = `
Question 1: Which of the following are valid C primitive/type keywords? (Choose 3 answers)
A. int
B. string
C. float
D. double
E. boolean
F. char
Answer: A, D, F

Question 2: Which layer of the OSI model handles routing?
a) Physical
b) Data Link
c) Transport
d) Session
e) Network
=> E

Question 3: Select two SQL DML statements: (Select two)
(A) SELECT
(B) CREATE
(C) UPDATE
(D) DROP
(E) ALTER
Đáp án: A, C
`;

    const res = tokenizeExamDocument(raw, 'fe_af_test.txt', 'PRF192');
    expect(res.questions).toHaveLength(3);

    const q1 = res.questions[0]!;
    expect(q1.options).toHaveLength(6);
    expect(q1.type).toBe('multiple');
    expect(q1.expectedAnswerCount).toBe(3);
    expect(q1.correctAnswer).toEqual([0, 3, 5]);

    const q2 = res.questions[1]!;
    expect(q2.options).toHaveLength(5);
    expect(q2.type).toBe('single');
    expect(q2.correctAnswer).toEqual([4]);

    const q3 = res.questions[2]!;
    expect(q3.options).toHaveLength(5);
    expect(q3.type).toBe('multiple');
    expect(q3.expectedAnswerCount).toBe(2);
    expect(q3.correctAnswer).toEqual([0, 2]);
  });

  it('returns correctAnswer: [] and missing_answer warning without silent fallback to A', () => {
    const raw = `
Question 1: Which SQL clause filters records?
A. WHERE
B. HAVING
C. FROM
D. SELECT
E. JOIN

Question 2: What is the size of char in C?
A. 1 byte
B. 2 bytes
C. 4 bytes
D. 8 bytes
Answer: A
`;
    const res = tokenizeExamDocument(raw, 'no_fallback.txt', 'DBI202');
    expect(res.questions).toHaveLength(2);
    expect(res.questions[0]!.correctAnswer).toEqual([]);
    expect(res.questions[1]!.correctAnswer).toEqual([0]);

    const missingWarnings = res.warnings.filter((w) => w.type === 'missing_answer');
    expect(missingWarnings).toHaveLength(1);
    expect(missingWarnings[0]!.questionIndex).toBe(1);
  });

  it('parses Quick Key Import strings including multi-select A–F (1A 2BD 3C 4AEF)', () => {
    const map = parseQuickAnswerKey('1A 2BD 3C 4AEF');
    expect(map).toEqual({
      1: [0],
      2: [1, 3],
      3: [2],
      4: [0, 4, 5],
    });
  });

  it('imports Quizlet TSV (term\\tdefinition), structured CSV, and raw text with unfenced C/Java/SQL code', () => {
    // 1. Quizlet TSV (generated with qwen/qwen3-14b NWC203c fixture)
    const tsv = [
      'IP Address\tA unique identifier assigned to a device on a network',
      'Subnet Mask\tUsed to divide a network into smaller subnetworks',
      'Router\tA device that forwards data packets between networks',
      'Switch\tA device that connects multiple devices within a local network',
    ].join('\n');

    const tsvRes = tokenizeExamDocument(tsv, 'nwc203c_quizlet.tsv', 'NWC203c');
    expect(tsvRes.questions).toHaveLength(4);
    tsvRes.questions.forEach((q) => {
      expect(q.options.length).toBe(4);
      expect(q.correctAnswer).toHaveLength(1);
      expect(q.options[q.correctAnswer[0]!]).toBeTruthy();
    });

    // 2. Structured CSV with quoted multi-select A–F answers
    const csv = [
      'Question,A,B,C,D,E,Answer,Explanation',
      '"What is the output of ++x when x=5?",5,6,7,8,9,B,Pre-increment increases x to 6 first.',
      '"Which are valid Java identifiers? (Choose 2 answers)",_count,123var,varName,my-var,class,"A, C",Identifiers start with letter or underscore.',
    ].join('\n');

    const csvRes = parseTabularDocument(csv, 'pro192.csv', 'csv', 'PRO192');
    expect(csvRes.questions).toHaveLength(2);
    expect(csvRes.questions[0]!.correctAnswer).toEqual([1]);
    expect(csvRes.questions[1]!.correctAnswer).toEqual([0, 2]);
    expect(csvRes.questions[1]!.type).toBe('multiple');

    // 3. Raw pasted text with unfenced C & SQL code auto-detection
    const rawCode = `
Question 1: What is the output of the following C code?
#include <stdio.h>
int main() {
    int a = 5;
    printf("%d", a * 2);
    return 0;
}
A. 5
B. 10
C. 15
D. Compile error
Answer: B

Question 2: What does this SQL query do?
SELECT Name, Salary
FROM Employees
WHERE Department = 'IT';
A. Deletes IT employees
B. Lists names and salaries of IT employees
C. Updates salaries
D. Drops table
Answer: B
`;

    const codeRes = tokenizeExamDocument(rawCode, 'raw_code.txt');
    expect(codeRes.questions).toHaveLength(2);
    expect(codeRes.questions[0]!.codeSnippet?.language).toBe('c');
    expect(codeRes.questions[0]!.codeSnippet?.code).toContain('#include <stdio.h>');
    expect(codeRes.questions[1]!.codeSnippet?.language).toBe('sql');
    expect(codeRes.questions[1]!.codeSnippet?.code).toContain('SELECT Name, Salary');
  });

  it('strips Studocu watermark/header noise and parses the real PRF192 Studocu PDF without crashing', async () => {
    const noiseSample = `
Downloaded by Nguyen Van A (anv@fpt.edu.vn)
lOMoARcPSD|12345678
1. What is sizeof(char)?
A. 1
B. 2
Page 1 of 16
Studocu is not sponsored or endorsed by any college or university
`;
    const scrubbed = stripPdfNoiseLines(noiseSample);
    expect(scrubbed).not.toMatch(/Downloaded by/i);
    expect(scrubbed).not.toMatch(/lOMoARcPSD/i);
    expect(scrubbed).not.toMatch(/Studocu is not sponsored/i);
    expect(scrubbed).toContain('What is sizeof(char)?');

    const pdfPath = path.resolve(
      process.cwd(),
      'question_banks',
      'Ôn Tập Tổng Hợp Môn PRF - Thí Nghiệm và Phân Tích Chương Trình - Studocu.pdf'
    );
    expect(fs.existsSync(pdfPath)).toBe(true);

    const fileBytes = fs.readFileSync(pdfPath);
    const arrayBuffer = fileBytes.buffer.slice(
      fileBytes.byteOffset,
      fileBytes.byteOffset + fileBytes.byteLength
    );

    const extracted = await parsePdfBuffer(arrayBuffer);
    expect(extracted.length).toBeGreaterThan(500);
    expect(extracted).not.toMatch(/Downloaded by/i);
    expect(extracted).not.toMatch(/lOMoARcPSD/i);

    const parsed = tokenizeExamDocument(
      extracted,
      'Ôn Tập Tổng Hợp Môn PRF - Thí Nghiệm và Phân Tích Chương Trình - Studocu.pdf'
    );
    expect(parsed.courseCode).toBe('PRF192');
    expect(parsed.questions.length).toBeGreaterThanOrEqual(25);
    // Ensure tight PDF options like "A.stdio.h" were properly parsed
    const q1 = parsed.questions[0]!;
    expect(q1.options.length).toBeGreaterThanOrEqual(4);
    expect(q1.options.some((o) => o.includes('stdio.h'))).toBe(true);
  });

  it('blocks XSS payloads (<script>, onerror=, javascript:) in questions and options', () => {
    const evilHtml = `
      <div class="q-text">Test <script>window.__xss=1</script><img src="x" onerror="alert(1)"></div>
      <a href="javascript:alert(2)">click</a>
    `;
    const clean = sanitizeHtml(evilHtml);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('javascript:');
  });
});

describe('Phase 5.2 — FE Engine, Subset Slicing, 10-Point Scoring & Retry Wrong', () => {
  it('sliceOrSampleExam draws N unique random questions, preserves range 1–50 order, and remaps A–F shuffled answers accurately', () => {
    const bank = makeSyntheticExam(120);

    // 1. Random 50 distinct questions
    const rand50 = sliceOrSampleExam(bank, {
      selectionMode: 'random',
      randomCount: 50,
      shuffleOptions: true,
    });
    expect(rand50.questions).toHaveLength(50);
    const uniqueIds = new Set(rand50.questions.map((q) => q.id));
    expect(uniqueIds.size).toBe(50);

    // 2. Range 1–50 preserves original order
    const range50 = sliceOrSampleExam(bank, {
      selectionMode: 'range',
      rangeStart: 1,
      rangeEnd: 50,
      shuffleQuestions: false,
      shuffleOptions: false,
    });
    expect(range50.questions).toHaveLength(50);
    expect(range50.questions[0]!.id).toBe('syn_q_1');
    expect(range50.questions[49]!.id).toBe('syn_q_50');

    // 3. Option shuffle preserves exact answer text mapping for A–F multi-select
    const multiQ = bank.questions[0]!; // correctAnswer: [0, 3, 5] => Opt A, Opt D, Opt F
    const originalCorrectTexts = multiQ.correctAnswer.map((i) => multiQ.options[i]).sort();
    const shuffled = shuffleQuestionOptions(multiQ);
    const newCorrectTexts = shuffled.correctAnswer.map((i) => shuffled.options[i]).sort();
    expect(newCorrectTexts).toEqual(originalCorrectTexts);
  });

  it('grades strictly on 10-point FE scale (20/50 => 4.00 PASS, 19/50 => 3.80 FAIL, incomplete multi-select => 0)', () => {
    expect(computeFeScore10(20, 50)).toBe(4.0);
    expect(computeFeScore10(19, 50)).toBe(3.8);

    const exam50 = makeSyntheticExam(50);

    const makeAttemptWithCorrectCount = (n: number): ExamAttempt => {
      const answers: Record<number, number[]> = {};
      exam50.questions.forEach((q, idx) => {
        answers[idx] = idx < n ? [...q.correctAnswer] : [1]; // index 1 is wrong for syn_q_1 (multi [0,3,5]), ensure wrong below
        if (idx >= n) {
          // Pick a definitely wrong option index
          const wrongIdx = [0, 1, 2, 3, 4, 5].find((o) => !q.correctAnswer.includes(o))!;
          answers[idx] = [wrongIdx];
        }
      });
      return {
        id: `att_${n}`,
        examId: exam50.id,
        examTitle: exam50.title,
        mode: 'exam',
        startedAt: Date.now() - 60000,
        submittedAt: Date.now(),
        timeRemainingSeconds: 3000,
        totalDurationSeconds: 3600,
        answers,
        flaggedQuestions: [0, 4],
        eliminatedOptions: {},
        isCompleted: true,
        timeSpentPerQuestion: {},
      };
    };

    const pass20 = analyticsService.generateReport(exam50, makeAttemptWithCorrectCount(20));
    expect(pass20.score10).toBe(4.0);
    expect(pass20.passed).toBe(true);
    expect(pass20.safePass).toBe(false);

    const fail19 = analyticsService.generateReport(exam50, makeAttemptWithCorrectCount(19));
    expect(fail19.score10).toBe(3.8);
    expect(fail19.passed).toBe(false);

    // Strict multi-select: missing 1 of 3 choices => false (0 points)
    const multiQ = exam50.questions[0]!; // correctAnswer [0, 3, 5]
    expect(isQuestionCorrect(multiQ, [0, 3])).toBe(false);
    expect(isQuestionCorrect(multiQ, [0, 3, 5, 1])).toBe(false);
    expect(isQuestionCorrect(multiQ, [5, 0, 3])).toBe(true);
  });

  it('createWrongQuestionsRetryExam & createFlaggedQuestionsRetryExam preserve content, imageUrl, codeSnippet, and correctAnswer', () => {
    const exam = makeSyntheticExam(5);
    const attempt: ExamAttempt = {
      id: 'att_retry_test',
      examId: exam.id,
      examTitle: exam.title,
      mode: 'exam',
      startedAt: Date.now() - 10000,
      submittedAt: Date.now(),
      timeRemainingSeconds: 3500,
      totalDurationSeconds: 3600,
      answers: {
        0: [0, 3, 5], // correct
        1: [0], // wrong (correct is [1], has imageUrl + codeSnippet!)
        2: [2], // correct
        3: [0], // wrong (correct is [3])
        4: [4], // correct
      },
      flaggedQuestions: [1, 4],
      eliminatedOptions: {},
      isCompleted: true,
      timeSpentPerQuestion: {},
    };

    const retryWrong = createWrongQuestionsRetryExam(exam, attempt);
    expect(retryWrong).not.toBeNull();
    expect(retryWrong!.questions).toHaveLength(2);

    const firstWrong = retryWrong!.questions[0]!;
    expect(firstWrong.text).toBe(exam.questions[1]!.text);
    expect(firstWrong.imageUrl).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(firstWrong.codeSnippet).toEqual(exam.questions[1]!.codeSnippet);
    expect(firstWrong.correctAnswer).toEqual(exam.questions[1]!.correctAnswer);

    const retryFlagged = createFlaggedQuestionsRetryExam(exam, attempt);
    expect(retryFlagged).not.toBeNull();
    expect(retryFlagged!.questions).toHaveLength(2);
    expect(retryFlagged!.questions.map((q) => q.text)).toEqual([
      exam.questions[1]!.text,
      exam.questions[4]!.text,
    ]);
  });
});
