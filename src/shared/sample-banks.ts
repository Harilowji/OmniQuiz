/**
 * src/shared/sample-banks.ts - Built-in Multi-Subject Sample Question Banks
 * Uses dynamic imports for JSON fixtures so the main entry bundle stays lean.
 */

import type { Exam, Question, QuestionType } from './types';

interface RawFixtureQuestion {
  id: string;
  index: number;
  text: string;
  type: string;
  options: string[];
  correctAnswer: number[];
  explanation?: string;
  passage?: string;
  subject?: string;
  codeSnippet?: {
    code: string;
    language: string;
  };
}

interface RawFixtureExam {
  id: string;
  title: string;
  description: string;
  subject: string;
  durationMinutes: number;
  totalQuestions: number;
  createdAt: string;
  updatedAt: string;
  questions: RawFixtureQuestion[];
}

function parseQuestionType(typeStr: string): QuestionType {
  switch (typeStr) {
    case 'multiple':
      return 'multiple';
    case 'true_false':
      return 'true_false';
    case 'fill_in':
      return 'fill_in';
    default:
      return 'single';
  }
}

export const SAMPLE_PIN_MAP: Record<string, string> = {
  informatics_10: '101201',
  chem_40_pdf: '102202',
  math_50: '103203',
  sat_math: '104204',
  physics_12: '105205',
  chem_12: '106206',
  english_thpt: '107207',
  social_12: '108208',
  quick_5: '109209',
};

export interface SampleExamMeta {
  key: string;
  pin: string;
}

export const SAMPLE_EXAM_METADATA: SampleExamMeta[] = Object.entries(SAMPLE_PIN_MAP).map(
  ([key, pin]) => ({ key, pin })
);

const SAMPLE_LOADERS: Record<string, () => Promise<{ default: RawFixtureExam }>> = {
  informatics_10: () => import('./fixtures/informatics_10.json'),
  chem_40_pdf: () => import('./fixtures/chem_40_pdf.json'),
  math_50: () => import('./fixtures/math_50.json'),
  sat_math: () => import('./fixtures/sat_math.json'),
  physics_12: () => import('./fixtures/physics_12.json'),
  chem_12: () => import('./fixtures/chem_12.json'),
  english_thpt: () => import('./fixtures/english_thpt.json'),
  social_12: () => import('./fixtures/social_12.json'),
  quick_5: () => import('./fixtures/quick_5.json'),
};

const loadedCache = new Map<string, Exam>();

function transformFixtureToExam(raw: RawFixtureExam, customPin?: string): Exam {
  const questions: Question[] = raw.questions.map((q) => ({
    id: q.id,
    index: q.index,
    text: q.text,
    type: parseQuestionType(q.type),
    options: [...q.options],
    correctAnswer: [...q.correctAnswer],
    explanation: q.explanation,
    passage: q.passage,
    subject: q.subject,
    codeSnippet: q.codeSnippet
      ? {
          code: q.codeSnippet.code,
          language: q.codeSnippet.language,
        }
      : undefined,
  }));

  const pin = customPin || SAMPLE_PIN_MAP[raw.id] || '100000';

  return {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    subject: raw.subject,
    durationMinutes: raw.durationMinutes,
    totalQuestions: questions.length,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    roomCode: pin,
    questions,
  };
}

/**
 * Lazy-load a specific sample exam by its identifier key
 */
export async function getSampleExamByKey(key: string): Promise<Exam | undefined> {
  const cached = loadedCache.get(key);
  if (cached) return cached;

  const loader = SAMPLE_LOADERS[key];
  if (!loader) return undefined;

  const mod = await loader();
  const exam = transformFixtureToExam(mod.default, SAMPLE_PIN_MAP[key]);
  loadedCache.set(key, exam);
  return exam;
}

/**
 * Lazy-load all sample exams (used on demand when seeding or browsing banks)
 */
export async function getPreloadedSampleExams(): Promise<Exam[]> {
  const keys = Object.keys(SAMPLE_LOADERS);
  const loaded = await Promise.all(keys.map((k) => getSampleExamByKey(k)));
  return loaded.filter((e): e is Exam => e !== undefined);
}

/**
 * Find a sample exam by its 6-digit room PIN code (loads only the matching fixture)
 */
export async function findSampleExamByPin(pin: string): Promise<Exam | undefined> {
  const cleanPin = pin.trim().toUpperCase();
  const entry = Object.entries(SAMPLE_PIN_MAP).find(([, p]) => p === cleanPin);
  if (!entry) return undefined;
  return getSampleExamByKey(entry[0]);
}
