/**
 * src/features/editor/azota-exam-studio.ts
 * Unified Azota Exam Studio:
 * Consolidates Question Studio & Smart Review Split-Screen Editor into one single-source module
 * supporting all 3 GDPT 2018 question types, points weighting, chapter & cognitive level tags,
 * Ctrl+V WebP image compression, KaTeX live preview, and AI Vision OCR integration.
 */

import type { Exam, Question, QuestionType } from '../../shared/types';
import type { ParseExamReportResult } from '../parser/document-parser';
import { questionStudio } from './question-studio';
import { smartReviewEditor } from '../parser/smart-review-editor';
import { getDefaultQuestionPoints } from '../exam-engine/gdpt-scoring';

export type CognitiveTag = 'NB' | 'TH' | 'VD' | 'VDC';

export interface AzotaStudioQuestionMeta {
  points: number;
  chapter: string;
  cognitiveLevel: CognitiveTag;
}

export class AzotaExamStudio {
  public openFromExam(
    exam?: Exam | null,
    onApply?: (updatedExam: Exam) => void,
    rawSource?: string
  ): void {
    const normalizedExam = exam ? this.normalizeExamMetadata(exam) : null;
    questionStudio.open(normalizedExam, onApply, rawSource);
  }

  public openFromParseReport(
    report: ParseExamReportResult,
    onConfirm: (verifiedExam: Exam) => void
  ): void {
    const normalized: ParseExamReportResult = {
      ...report,
      exam: this.normalizeExamMetadata(report.exam),
    };
    smartReviewEditor.open(normalized, (verified) => {
      onConfirm(this.normalizeExamMetadata(verified));
    });
  }

  public close(): void {
    questionStudio.close();
  }

  public appendQuestions(questions: Question[]): void {
    questionStudio.appendOrReplaceQuestions(questions.map((q) => this.normalizeQuestionMetadata(q)));
  }

  public parseAnswerKeyString(input: string, startIndex: number = 1): Record<number, number> {
    return questionStudio.parseAnswerKeyString(input, startIndex);
  }

  public createBlankQuestion(
    index: number,
    type: QuestionType = 'multiple_choice',
    meta?: Partial<AzotaStudioQuestionMeta>
  ): Question {
    const base = questionStudio.createBlankQuestion(index);
    const q: Question = {
      ...base,
      type,
      chapter: meta?.chapter || 'Chung',
      cognitiveLevel: meta?.cognitiveLevel || 'NB',
    };
    q.points = meta?.points ?? getDefaultQuestionPoints(q);
    return q;
  }

  public normalizeQuestionMetadata(q: Question): Question {
    return {
      ...q,
      points: typeof q.points === 'number' && q.points > 0 ? q.points : getDefaultQuestionPoints(q),
      chapter: q.chapter || 'Chung',
      cognitiveLevel: q.cognitiveLevel || 'NB',
    };
  }

  public normalizeExamMetadata(exam: Exam): Exam {
    return {
      ...exam,
      questions: (exam.questions || []).map((q) => this.normalizeQuestionMetadata(q)),
    };
  }
}

export const azotaExamStudio = new AzotaExamStudio();
