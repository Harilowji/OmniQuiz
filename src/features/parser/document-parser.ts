/**
 * src/features/parser/document-parser.ts - Main Thread Client for FPT FE Document Parsing
 * Handles DOCX, PDF, TXT, CSV, TSV, JSON backup, and direct Quizlet/Text pasting.
 */

import type {
  ParserWorkerPayload,
  ParserWorkerResult,
  ParserWarning,
  Exam,
  ExamSourceType,
} from '../../shared/types';
import {
  tokenizeExamDocument,
  parseTabularDocument,
  parsePdfBuffer,
} from '../../../workers/document-parser.worker';
import { detectFptCourseCode } from '../../shared/sample-banks';

export interface ParseExamReportResult {
  exam: Exam;
  warnings: ParserWarning[];
  rawExtractedText?: string;
}

export class DocumentParserService {
  private worker: Worker | null = null;

  constructor() {
    this.initWorker();
  }

  private initWorker(): void {
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(
          new URL('../../../workers/document-parser.worker.ts', import.meta.url),
          { type: 'module' }
        );
      } catch (err) {
        console.warn('[Parser Worker Spawn Warning] Falling back to main thread:', err);
        this.worker = null;
      }
    }
  }

  /**
   * Parse uploaded File (.docx, .pdf, .txt, .csv, .tsv, .json) and return Exam + Warnings Report
   */
  async parseFileWithReport(
    file: File,
    subjectHint?: string,
    onProgress?: (percent: number, status: string) => void
  ): Promise<ParseExamReportResult> {
    const ext = (file.name.split('.').pop()?.toLowerCase() || 'txt') as ExamSourceType;
    onProgress?.(15, `Đang đọc tệp ${file.name}...`);

    // Direct JSON exam backup import
    if (ext === 'json') {
      const jsonText = await file.text();
      const parsed = JSON.parse(jsonText) as Partial<Exam> & { exams?: Exam[] };
      const target: Partial<Exam> | undefined = Array.isArray(parsed.questions)
        ? parsed
        : Array.isArray(parsed.exams) && parsed.exams[0]
          ? parsed.exams[0]
          : undefined;

      if (!target || !Array.isArray(target.questions) || target.questions.length === 0) {
        throw new Error('File JSON không chứa danh sách câu hỏi hợp lệ.');
      }

      const now = new Date().toISOString();
      const courseCode =
        target.courseCode || detectFptCourseCode(target.title || file.name) || target.subject || 'FE';
      const exam: Exam = {
        id: target.id || `exam_json_${Date.now()}`,
        title: target.title || file.name.replace(/\.json$/i, ''),
        description: target.description || `Nhập từ file JSON (${target.questions.length} câu)`,
        subject: courseCode,
        courseCode,
        sourceType: 'json',
        durationMinutes: target.durationMinutes || 60,
        totalQuestions: target.questions.length,
        createdAt: target.createdAt || now,
        updatedAt: now,
        questions: target.questions.map((q, idx) => ({ ...q, index: idx + 1 })),
      };

      const warnings: ParserWarning[] = [];
      exam.questions.forEach((q) => {
        if (!q.correctAnswer || q.correctAnswer.length === 0) {
          warnings.push({
            questionIndex: q.index,
            type: 'missing_answer',
            message: `Câu ${q.index} chưa có đáp án đúng.`,
          });
        }
      });

      onProgress?.(100, 'Nhập file JSON hoàn tất!');
      return { exam, warnings, rawExtractedText: jsonText };
    }

    const fileBuffer = await file.arrayBuffer();
    onProgress?.(40, `Đang bóc tách câu hỏi & đáp án (${file.name})...`);

    let result: ParserWorkerResult;

    if (this.worker && (ext === 'docx' || ext === 'pdf')) {
      result = await new Promise<ParserWorkerResult>((resolve, reject) => {
        if (!this.worker) return reject(new Error('Worker không khả dụng'));
        const timeout = setTimeout(() => {
          reject(new Error('Quá thời gian bóc tách tài liệu (30s).'));
        }, 30000);

        this.worker.onmessage = (e: MessageEvent<ParserWorkerResult>) => {
          clearTimeout(timeout);
          resolve(e.data);
        };
        this.worker.onerror = (err) => {
          clearTimeout(timeout);
          reject(err);
        };

        const payload: ParserWorkerPayload = {
          fileBuffer,
          fileName: file.name,
          fileType: 'auto',
          subjectHint,
        };
        this.worker.postMessage(payload, [fileBuffer]);
      });
    } else if (ext === 'pdf') {
      const pdfText = await parsePdfBuffer(fileBuffer);
      const parsed = tokenizeExamDocument(pdfText, file.name, subjectHint);
      result = { success: true, ...parsed, rawExtractedText: pdfText };
    } else {
      const decoder = new TextDecoder('utf-8');
      const text = decoder.decode(fileBuffer);
      const parsed =
        ext === 'csv' || ext === 'tsv'
          ? parseTabularDocument(text, file.name, ext, subjectHint)
          : tokenizeExamDocument(text, file.name, subjectHint);
      result = { success: true, ...parsed, rawExtractedText: text };
    }

    if (!result.success || result.questions.length === 0) {
      throw new Error(
        result.error ||
          'Không nhận diện được câu hỏi từ file đã chọn. Hãy kiểm tra định dạng A/B/C/D hoặc dùng nút Dán đề nhanh.'
      );
    }

    onProgress?.(90, `Đã bóc tách ${result.questions.length} câu hỏi!`);

    const now = new Date().toISOString();
    const courseCode =
      result.courseCode || detectFptCourseCode(result.examTitle || file.name) || subjectHint || 'FE';

    const exam: Exam = {
      id: `exam_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      title: result.examTitle,
      description: result.description || `Bộ đề gồm ${result.questions.length} câu hỏi`,
      subject: courseCode,
      courseCode,
      sourceType: ext,
      durationMinutes: result.durationMinutes || 60,
      totalQuestions: result.questions.length,
      createdAt: now,
      updatedAt: now,
      questions: result.questions,
    };

    onProgress?.(100, 'Hoàn tất phân tích!');
    return {
      exam,
      warnings: result.warnings || [],
      rawExtractedText: result.rawExtractedText,
    };
  }

  /**
   * Parse raw pasted text (Quizlet TSV/semicolon export or plain FPT exam text)
   */
  parseRawTextWithReport(
    rawText: string,
    titleHint = 'Đề dán nhanh FE',
    subjectHint?: string
  ): ParseExamReportResult {
    const parsed = tokenizeExamDocument(rawText, titleHint, subjectHint);
    if (parsed.questions.length === 0) {
      throw new Error(
        'Không nhận diện được câu hỏi từ văn bản vừa dán. Hỗ trợ định dạng Câu 1 / A–F hoặc Quizlet (phân tách bằng Tab / ;).'
      );
    }

    const now = new Date().toISOString();
    const courseCode =
      parsed.courseCode || detectFptCourseCode(parsed.examTitle || titleHint) || subjectHint || 'FE';

    const exam: Exam = {
      id: `exam_paste_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      title: parsed.examTitle || titleHint,
      description: parsed.description,
      subject: courseCode,
      courseCode,
      sourceType: 'paste',
      durationMinutes: parsed.durationMinutes || 60,
      totalQuestions: parsed.questions.length,
      createdAt: now,
      updatedAt: now,
      questions: parsed.questions,
    };

    return {
      exam,
      warnings: parsed.warnings,
      rawExtractedText: rawText,
    };
  }

  async parseFile(
    file: File,
    subjectHint?: string,
    onProgress?: (percent: number, status: string) => void
  ): Promise<Exam> {
    const report = await this.parseFileWithReport(file, subjectHint, onProgress);
    return report.exam;
  }
}

export const documentParserService = new DocumentParserService();
