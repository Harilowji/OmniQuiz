/**
 * src/features/exam-engine/gdpt-scoring.ts
 * Pure TypeScript GDPT 2018 3-part weighted grading & shuffled-option decoder,
 * mirroring the PostgreSQL `internal_grade_session` RPC logic.
 */

import type { Question } from '../../shared/types';

export function decodeShuffledOptionIndices(
  selectedIndices: number[],
  optionOrder?: number[]
): number[] {
  if (!Array.isArray(selectedIndices) || selectedIndices.length === 0) return [];
  const decoded = selectedIndices.map((idx) => {
    if (optionOrder && idx >= 0 && idx < optionOrder.length) {
      return optionOrder[idx] ?? idx;
    }
    return idx;
  });
  return [...new Set(decoded)].sort((a, b) => a - b);
}

export function getDefaultQuestionPoints(question: Question): number {
  if (typeof question.points === 'number' && question.points > 0) {
    return question.points;
  }
  if (question.type === 'true_false' || question.type === 'true_false_group') return 1.0;
  if (question.type === 'fill_in' || question.type === 'short_answer') return 0.5;
  return 0.25;
}

export interface GdptQuestionGradeResult {
  earnedPoints: number;
  maxPoints: number;
  isFullyCorrect: boolean;
}

export function scoreGdpt2018Question(
  question: Question,
  userAnswer: unknown,
  optionOrder?: number[]
): GdptQuestionGradeResult {
  const maxPoints = getDefaultQuestionPoints(question);

  // Part II: True/False 4-item group (10% / 25% / 50% / 100% of question points)
  if (question.type === 'true_false' || question.type === 'true_false_group') {
    const subItems = question.subItems || [];
    let matches = 0;
    const keys: Array<'a' | 'b' | 'c' | 'd'> = ['a', 'b', 'c', 'd'];

    if (userAnswer && typeof userAnswer === 'object' && !Array.isArray(userAnswer)) {
      const map = userAnswer as Record<string, boolean | undefined>;
      keys.forEach((k, idx) => {
        const expected = subItems[idx]?.isCorrect;
        if (typeof expected === 'boolean' && typeof map[k] === 'boolean' && map[k] === expected) {
          matches++;
        }
      });
    } else if (Array.isArray(userAnswer)) {
      const expectedSet = [...(question.correctAnswer || [])].sort((a, b) => a - b);
      const userSet = [...(userAnswer as number[])].sort((a, b) => a - b);
      keys.forEach((_k, idx) => {
        if (expectedSet.includes(idx) === userSet.includes(idx) && userSet.length > 0) {
          matches++;
        }
      });
    }

    const ratio = matches === 1 ? 0.1 : matches === 2 ? 0.25 : matches === 3 ? 0.5 : matches === 4 ? 1.0 : 0;
    return {
      earnedPoints: Number((maxPoints * ratio).toFixed(3)),
      maxPoints,
      isFullyCorrect: matches === 4,
    };
  }

  // Part III: Short answer numerical / text
  if (question.type === 'fill_in' || question.type === 'short_answer') {
    const normalize = (v: string) =>
      v
        .trim()
        .toLowerCase()
        .replace(/,/g, '.')
        .replace(/\.0+$/, '');
    const userStr = typeof userAnswer === 'string' ? normalize(userAnswer) : '';
    const keyStr = normalize(question.shortAnswerKey || '');
    const isCorrect = userStr.length > 0 && userStr === keyStr;
    return {
      earnedPoints: isCorrect ? maxPoints : 0,
      maxPoints,
      isFullyCorrect: isCorrect,
    };
  }

  // Part I: Multiple choice ABCD
  const selected = Array.isArray(userAnswer)
    ? decodeShuffledOptionIndices(userAnswer as number[], optionOrder)
    : [];
  const expected = [...(question.correctAnswer || [])].sort((a, b) => a - b);
  const isCorrect =
    selected.length > 0 &&
    selected.length === expected.length &&
    selected.every((v, idx) => v === expected[idx]);

  return {
    earnedPoints: isCorrect ? maxPoints : 0,
    maxPoints,
    isFullyCorrect: isCorrect,
  };
}

export function computeServerDeadlineRemainingSec(
  deadlineIso: string,
  serverNowIso: string,
  clientNowMs: number = Date.now()
): number {
  const deadlineMs = Date.parse(deadlineIso);
  const serverNowMs = Date.parse(serverNowIso);
  if (Number.isNaN(deadlineMs) || Number.isNaN(serverNowMs)) return 0;
  const offsetMs = serverNowMs - clientNowMs;
  const adjustedNow = clientNowMs + offsetMs;
  return Math.max(0, Math.floor((deadlineMs - adjustedNow) / 1000));
}
