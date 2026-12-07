/**
 * src/features/bank/matrix-generator.ts
 * Azota Question Bank & Matrix Exam Generator:
 * Generates N randomized exam codes (e.g. 101, 102, 103...) matching
 * Subject / Chapter / Cognitive Level (NB, TH, VD, VDC) / Question Type quotas
 * with zero duplicate questions within any single exam code.
 */

import type { Exam, Question, QuestionType } from '../../shared/types';

export type CognitiveLevel = 'NB' | 'TH' | 'VD' | 'VDC';

export interface BankQuestionItem extends Question {
  subject: string;
  chapter: string;
  cognitiveLevel: CognitiveLevel;
}

export interface MatrixSlotRule {
  subject?: string;
  chapter?: string;
  cognitiveLevel?: CognitiveLevel;
  questionType?: QuestionType;
  count: number;
}

export interface MatrixGenerationRequest {
  baseTitle: string;
  subject: string;
  durationMinutes: number;
  examCodes: string[];
  rules: MatrixSlotRule[];
}

function shuffleInPlace<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

function matchesRule(q: BankQuestionItem, rule: MatrixSlotRule): boolean {
  if (rule.subject && q.subject.toLowerCase() !== rule.subject.toLowerCase()) return false;
  if (rule.chapter && q.chapter.toLowerCase() !== rule.chapter.toLowerCase()) return false;
  if (rule.cognitiveLevel && q.cognitiveLevel !== rule.cognitiveLevel) return false;
  if (rule.questionType && q.type !== rule.questionType) return false;
  return true;
}

export function generateMatrixExams(
  bank: BankQuestionItem[],
  request: MatrixGenerationRequest
): Exam[] {
  const codes = request.examCodes.length > 0 ? request.examCodes : ['101'];
  const nowIso = new Date().toISOString();

  return codes.map((code) => {
    const pickedIds = new Set<string>();
    const selectedQuestions: Question[] = [];

    for (const rule of request.rules) {
      if (rule.count <= 0) continue;
      const candidates = shuffleInPlace(
        bank.filter((q) => !pickedIds.has(q.id) && matchesRule(q, rule))
      );
      if (candidates.length < rule.count) {
        throw new Error(
          `Ngân hàng không đủ câu hỏi cho quy tắc (${rule.chapter || 'Tất cả'} / ${rule.cognitiveLevel || 'Mọi mức độ'}): cần ${rule.count}, hiện có ${candidates.length}.`
        );
      }

      for (let i = 0; i < rule.count; i++) {
        const picked = candidates[i]!;
        pickedIds.add(picked.id);
        selectedQuestions.push({
          ...picked,
          index: selectedQuestions.length + 1,
        });
      }
    }

    return {
      id: `matrix_${code}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      title: `${request.baseTitle} - Mã đề ${code}`,
      description: `Sinh tự động theo ma trận GDPT 2018 (Mã đề ${code})`,
      subject: request.subject,
      durationMinutes: request.durationMinutes,
      totalQuestions: selectedQuestions.length,
      roomCode: code,
      mode: 'official',
      examModeStrict: true,
      createdAt: nowIso,
      updatedAt: nowIso,
      questions: selectedQuestions,
    };
  });
}
