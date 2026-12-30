/**
 * src/shared/sample-banks.ts - Built-in FPT University FE Sample Exams & Course Code Detection
 */

import type { Exam, Question, QuestionType } from './types';

export const FPT_COURSE_CODES = [
  'PRF192',
  'PRO192',
  'MAD101',
  'MAE101',
  'CEA201',
  'CSI104',
  'DBI202',
  'CSD201',
  'OSG202',
  'NWC203c',
  'WED201c',
  'SWE201c',
  'SWR302',
  'SWT301',
  'PRJ301',
  'PRN212',
  'MAS291',
  'IOT102',
  'JPD113',
  'SSG104',
] as const;

/**
 * Auto-detects an FPT University course code (e.g. PRF192, NWC203c, SWE201c) from file name or title.
 */
export function detectFptCourseCode(text: string): string | undefined {
  if (!text) return undefined;
  const upper = text.toUpperCase();

  for (const code of FPT_COURSE_CODES) {
    if (upper.includes(code.toUpperCase())) {
      return code;
    }
  }

  // Generic FPT course pattern: 3 letters + 3 digits + optional 'c' (e.g. LAB211, SSL101c)
  const generic = text.match(/\b([A-Za-z]{3}\d{3}[cC]?)\b/);
  if (generic?.[1]) {
    const raw = generic[1];
    return raw.slice(0, 6).toUpperCase() + (raw.length === 7 ? 'c' : '');
  }

  // Shorthand subject name detection (e.g. "Môn PRF" -> PRF192)
  if (/\bPRF\b/i.test(text)) return 'PRF192';
  if (/\bPRO\b/i.test(text)) return 'PRO192';
  if (/\bDBI\b/i.test(text)) return 'DBI202';
  if (/\bCSD\b/i.test(text)) return 'CSD201';
  if (/\bOSG\b/i.test(text)) return 'OSG202';
  if (/\bNWC\b/i.test(text)) return 'NWC203c';
  if (/\bSWE\b/i.test(text)) return 'SWE201c';
  if (/\bMAD\b/i.test(text)) return 'MAD101';
  if (/\bMAE\b/i.test(text)) return 'MAE101';
  if (/\bCEA\b/i.test(text)) return 'CEA201';

  return undefined;
}

interface RawFixtureQuestion {
  id: string;
  index: number;
  text: string;
  type: string;
  options: string[];
  correctAnswer: number[];
  expectedAnswerCount?: number;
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
  courseCode?: string;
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
    case 'short_answer':
      return 'short_answer';
    default:
      return 'single';
  }
}

const SAMPLE_LOADERS: Record<string, () => Promise<{ default: RawFixtureExam }>> = {
  fe_sample_prf192: () => import('./fixtures/fe_sample_prf192.json'),
  fe_sample_dbi202: () => import('./fixtures/fe_sample_dbi202.json'),
};

const loadedCache = new Map<string, Exam>();

function transformFixtureToExam(raw: RawFixtureExam): Exam {
  const questions: Question[] = raw.questions.map((q) => ({
    id: q.id,
    index: q.index,
    text: q.text,
    type: parseQuestionType(q.type),
    options: [...q.options],
    correctAnswer: [...q.correctAnswer],
    expectedAnswerCount: q.expectedAnswerCount,
    explanation: q.explanation,
    passage: q.passage,
    subject: q.subject || raw.subject,
    codeSnippet: q.codeSnippet
      ? { code: q.codeSnippet.code, language: q.codeSnippet.language }
      : undefined,
  }));

  return {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    subject: raw.subject,
    courseCode: raw.courseCode || detectFptCourseCode(raw.title) || raw.subject,
    sourceType: 'sample',
    durationMinutes: raw.durationMinutes,
    totalQuestions: questions.length,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    questions,
  };
}

export async function getSampleExamByKey(key: string): Promise<Exam | undefined> {
  const cached = loadedCache.get(key);
  if (cached) return structuredClone(cached);

  const loader = SAMPLE_LOADERS[key];
  if (!loader) return undefined;

  const mod = await loader();
  const exam = transformFixtureToExam(mod.default);
  loadedCache.set(key, exam);
  return structuredClone(exam);
}

export async function getPreloadedSampleExams(): Promise<Exam[]> {
  const keys = Object.keys(SAMPLE_LOADERS);
  const loaded = await Promise.all(keys.map((k) => getSampleExamByKey(k)));
  return loaded.filter((e): e is Exam => e !== undefined);
}
