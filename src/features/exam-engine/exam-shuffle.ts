/**
 * src/features/exam-engine/exam-shuffle.ts
 * Fisher-Yates Exam & Option Shuffling (A–F single & multi-select safe)
 * plus Random N-Question Subset & Sequential Range Slicing for 300+ question FPT banks.
 */

import type { Exam, ExamSliceConfig, Question } from '../../shared/types';

function fisherYatesShuffle<T>(arr: T[], rng: () => number = Math.random): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const temp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = temp;
  }
  return copy;
}

/**
 * Shuffles options of a single question while preserving 100% of correctAnswer indices (A–F, single or multi).
 */
export function shuffleQuestionOptions(q: Question, rng: () => number = Math.random): Question {
  if (!q.options || q.options.length <= 1) {
    return structuredClone(q);
  }

  const indexed = q.options.map((opt, originalIdx) => ({ opt, originalIdx }));
  const shuffled = fisherYatesShuffle(indexed, rng);

  const options = shuffled.map((item) => item.opt);
  const correctSet = Array.isArray(q.correctAnswer) ? q.correctAnswer : [];
  const correctAnswer = shuffled
    .map((item, newIdx) => (correctSet.includes(item.originalIdx) ? newIdx : -1))
    .filter((idx) => idx !== -1)
    .sort((a, b) => a - b);

  return {
    ...structuredClone(q),
    options,
    correctAnswer,
  };
}

/**
 * Shuffles questions and/or options while preserving correct answer mappings.
 */
export function shuffleExam(
  exam: Exam,
  shuffleQuestions: boolean,
  shuffleOptions: boolean,
  rng: () => number = Math.random
): Exam {
  let questions: Question[] = exam.questions.map((q) =>
    shuffleOptions ? shuffleQuestionOptions(q, rng) : structuredClone(q)
  );

  if (shuffleQuestions && questions.length > 1) {
    questions = fisherYatesShuffle(questions, rng);
  }

  questions = questions.map((q, idx) => ({
    ...q,
    index: idx + 1,
  }));

  return {
    ...exam,
    totalQuestions: questions.length,
    questions,
  };
}

/**
 * Extracts a subset of questions from an exam bank:
 * - 'all': keep every question
 * - 'random': sample N distinct questions randomly without duplicates
 * - 'range': take questions [rangeStart..rangeEnd] (1-indexed inclusive) preserving original order
 * Then optionally shuffles question order and/or option order (A–F).
 */
export function sliceOrSampleExam(
  exam: Exam,
  config: ExamSliceConfig,
  rng: () => number = Math.random
): Exam {
  const total = Array.isArray(exam.questions) ? exam.questions.length : 0;
  if (total === 0) {
    return {
      ...structuredClone(exam),
      totalQuestions: 0,
      questions: [],
    };
  }
  let selected: Question[] = exam.questions.map((q) => structuredClone(q));
  let titleSuffix = '';

  if (config.selectionMode === 'random') {
    const requested = Math.max(1, Math.min(total, Math.floor(config.randomCount || total)));
    if (requested < total) {
      selected = fisherYatesShuffle(selected, rng).slice(0, requested);
      titleSuffix = ` (Rút ${requested}/${total} câu)`;
    }
  } else if (config.selectionMode === 'range') {
    const rawStart = Math.floor(config.rangeStart ?? 1);
    const rawEnd = Math.floor(config.rangeEnd ?? total);
    const start = Math.max(1, Math.min(total, rawStart));
    const end = Math.max(start, Math.min(total, rawEnd));
    selected = selected.slice(start - 1, end);
    if (start > 1 || end < total) {
      titleSuffix = ` (Câu ${start}–${end})`;
    }
  }

  if (config.shuffleOptions) {
    selected = selected.map((q) => shuffleQuestionOptions(q, rng));
  }

  // Note: for 'range' mode, preserve sequential order unless shuffleQuestions is explicitly true.
  // For 'random' mode, items are already sampled randomly; if shuffleQuestions is true and requested === total, shuffle them too.
  if (config.shuffleQuestions && selected.length > 1) {
    selected = fisherYatesShuffle(selected, rng);
  }

  selected = selected.map((q, idx) => ({
    ...q,
    index: idx + 1,
  }));

  return {
    ...exam,
    title: titleSuffix ? `${exam.title}${titleSuffix}` : exam.title,
    totalQuestions: selected.length,
    questions: selected,
  };
}
