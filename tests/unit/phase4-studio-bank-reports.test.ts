/**
 * tests/unit/phase4-studio-bank-reports.test.ts
 * Verifies Phase 4: AzotaExamStudio normalization, Matrix Exam Generator,
 * Unicode Vietnamese PDF HTML preservation, and 3-sheet ExcelJS Gradebook + Histogram.
 */

import { describe, it, expect } from 'vitest';
import { azotaExamStudio } from '../../src/features/editor/azota-exam-studio';
import { generateMatrixExams, type BankQuestionItem } from '../../src/features/bank/matrix-generator';
import { analyticsService } from '../../src/features/analytics/analytics-service';
import type { Exam } from '../../src/shared/types';

describe('Phase 4: Azota Exam Studio, Matrix Bank & Reports', () => {
  it('normalizes GDPT 2018 metadata (points, chapter, cognitiveLevel) in AzotaExamStudio', () => {
    const q1 = azotaExamStudio.createBlankQuestion(1, 'multiple_choice');
    const q2 = azotaExamStudio.createBlankQuestion(2, 'true_false_group', {
      chapter: 'Hàm số',
      cognitiveLevel: 'VD',
    });
    const q3 = azotaExamStudio.createBlankQuestion(3, 'short_answer');

    expect(q1.points).toBe(0.25);
    expect(q2.points).toBe(1.0);
    expect(q2.chapter).toBe('Hàm số');
    expect(q2.cognitiveLevel).toBe('VD');
    expect(q3.points).toBe(0.5);
  });

  it('generates N matrix exam codes with zero duplicate questions per exam', () => {
    const bank: BankQuestionItem[] = [
      { id: 'b1', index: 1, type: 'multiple_choice', text: 'NB 1', options: ['A', 'B', 'C', 'D'], correctAnswer: [0], subject: 'Toán', chapter: 'Chương 1', cognitiveLevel: 'NB', points: 0.25 },
      { id: 'b2', index: 2, type: 'multiple_choice', text: 'NB 2', options: ['A', 'B', 'C', 'D'], correctAnswer: [1], subject: 'Toán', chapter: 'Chương 1', cognitiveLevel: 'NB', points: 0.25 },
      { id: 'b3', index: 3, type: 'multiple_choice', text: 'NB 3', options: ['A', 'B', 'C', 'D'], correctAnswer: [2], subject: 'Toán', chapter: 'Chương 1', cognitiveLevel: 'NB', points: 0.25 },
      { id: 'b4', index: 4, type: 'short_answer', text: 'VD 1', options: [], correctAnswer: [], shortAnswerKey: '42', subject: 'Toán', chapter: 'Chương 2', cognitiveLevel: 'VD', points: 0.5 },
      { id: 'b5', index: 5, type: 'short_answer', text: 'VD 2', options: [], correctAnswer: [], shortAnswerKey: '99', subject: 'Toán', chapter: 'Chương 2', cognitiveLevel: 'VD', points: 0.5 },
    ];

    const exams = generateMatrixExams(bank, {
      baseTitle: 'Kiểm tra Giữa kỳ I',
      subject: 'Toán',
      durationMinutes: 45,
      examCodes: ['101', '102', '103'],
      rules: [
        { chapter: 'Chương 1', cognitiveLevel: 'NB', count: 2 },
        { chapter: 'Chương 2', cognitiveLevel: 'VD', count: 1 },
      ],
    });

    expect(exams).toHaveLength(3);
    for (const ex of exams) {
      expect(ex.questions).toHaveLength(3);
      const uniqueIds = new Set(ex.questions.map((q) => q.id));
      expect(uniqueIds.size).toBe(3);
    }
  });

  it('preserves full Vietnamese Unicode accents in printable PDF report HTML', () => {
    const exam: Exam = {
      id: 'ex_vn',
      title: 'Đề kiểm tra Vật Lý — Chương Dao Động Điều Hòa',
      subject: 'Vật Lý',
      durationMinutes: 45,
      totalQuestions: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [
        {
          id: 'q1',
          index: 1,
          type: 'multiple_choice',
          text: 'Phương trình li độ của vật dao động điều hòa là gì?',
          options: ['x = Acos(ωt + φ)', 'v = ωA', 'a = -ω²x', 'F = -kx'],
          correctAnswer: [0],
        },
      ],
    };

    const html = analyticsService.buildPrintableReportHtml(exam);
    expect(html).toContain('Đề kiểm tra Vật Lý — Chương Dao Động Điều Hòa');
    expect(html).toContain('Phương trình li độ của vật dao động điều hòa là gì?');
  });

  it('builds 3-sheet ExcelJS gradebook and computes score histogram + top missed questions', async () => {
    const exam: Exam = {
      id: 'ex_xlsx',
      title: 'Toán 12',
      subject: 'Toán',
      durationMinutes: 45,
      totalQuestions: 2,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [
        { id: 'q1', index: 0, type: 'multiple_choice', text: 'Câu dễ', options: ['A', 'B'], correctAnswer: [0], points: 0.25 },
        { id: 'q2', index: 1, type: 'multiple_choice', text: 'Câu khó', options: ['A', 'B'], correctAnswer: [1], points: 0.25 },
      ],
    };

    const submissions = [
      {
        candidateName: 'Nguyễn An',
        candidateSbd: '001',
        score: 5.0,
        correctCount: 1,
        totalQuestions: 2,
        timeSpentSeconds: 300,
        tabSwitches: 0,
        submittedAt: '2026-12-05T10:00:00Z',
        answers: { q1: [0], q2: [0] },
      },
      {
        candidateName: 'Trần Bình',
        candidateSbd: '002',
        score: 10.0,
        correctCount: 2,
        totalQuestions: 2,
        timeSpentSeconds: 280,
        tabSwitches: 1,
        submittedAt: '2026-12-05T10:01:00Z',
        answers: { q1: [0], q2: [1] },
      },
    ];

    const wb = await analyticsService.buildClassGradebookWorkbook(exam, submissions, [
      { candidateName: 'Trần Bình', eventType: 'tab_blur', detail: 'Rời tab', occurredAt: '2026-12-05T09:58:00Z' },
    ]);

    expect(wb.worksheets.map((w) => w.name)).toEqual([
      '1. Bảng điểm tổng hợp',
      '2. Chi tiết đúng-sai',
      '3. Nhật ký giám sát',
    ]);

    const histogram = analyticsService.computeScoreHistogram([5.0, 10.0]);
    expect(histogram.find((b) => b.label === '5 - <6.5')?.count).toBe(1);
    expect(histogram.find((b) => b.label === '9 - 10')?.count).toBe(1);

    const missed = analyticsService.computeTopMissedQuestions(exam, submissions, 1);
    expect(missed[0]?.questionText).toBe('Câu khó');
    expect(missed[0]?.missRatePercent).toBe(50);
  }, 15_000);
});
