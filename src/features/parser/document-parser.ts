/**
 * src/features/parser/document-parser.ts - Main Thread Client for FPT FE Document Parsing
 * Handles DOCX, PDF, TXT, CSV, TSV, JSON backup, direct Quizlet/Text pasting,
 * parallel multi-file merging, and smart duplicate reporting.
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
  deduplicateQuestions,
  findDuplicateQuestionGroups,
  normalizeQuestionTextForDedup,
  scoreQuestionCompleteness,
} from '../../../workers/document-parser.worker';
import { detectFptCourseCode } from '../../shared/sample-banks';

export {
  deduplicateQuestions,
  findDuplicateQuestionGroups,
  normalizeQuestionTextForDedup,
  scoreQuestionCompleteness,
};

export interface ParseExamReportResult {
  exam: Exam;
  warnings: ParserWarning[];
  rawExtractedText?: string;
  duplicateCount?: number;
  sourceFilesCount?: number;
}

/**
 * Pure helper to merge multiple parsed exam reports (e.g. PRF192_SP25.docx + PRF192_SU25.pdf)
 * into a single unified Exam with combined warnings, raw text, and duplicate count report.
 */
export function mergeParsedExamReports(reports: ParseExamReportResult[]): ParseExamReportResult {
  if (reports.length === 0) {
    throw new Error('Không có bộ đề nào để gộp.');
  }
  if (reports.length === 1) {
    const single = reports[0]!;
    const dup = findDuplicateQuestionGroups(single.exam.questions);
    return {
      ...single,
      duplicateCount: dup.duplicateCount,
      sourceFilesCount: 1,
    };
  }

  const now = new Date().toISOString();
  const mergedQuestions = reports.flatMap((r) => r.exam.questions.map((q) => structuredClone(q)));

  // Re-index cleanly 1..N and recompute warnings against final indices
  const warnings: ParserWarning[] = [];
  mergedQuestions.forEach((q, idx) => {
    q.index = idx + 1;
    if (q.type !== 'short_answer') {
      if (!q.options || q.options.length < 2) {
        warnings.push({
          questionIndex: q.index,
          type: 'missing_options',
          message: `Câu ${q.index} chỉ có ${q.options?.length ?? 0} lựa chọn.`,
        });
      }
      if (!q.correctAnswer || q.correctAnswer.length === 0) {
        warnings.push({
          questionIndex: q.index,
          type: 'missing_answer',
          message: `Câu ${q.index} chưa có đáp án đúng.`,
        });
      }
    } else if (!q.shortAnswerKey?.trim()) {
      warnings.push({
        questionIndex: q.index,
        type: 'missing_answer',
        message: `Câu ${q.index} chưa có đáp số.`,
      });
    }
  });

  // Determine dominant FPT course code across merged files
  const codeCounts = new Map<string, number>();
  for (const r of reports) {
    const c = (r.exam.courseCode || r.exam.subject || '').trim().toUpperCase();
    if (c && c !== 'FE') {
      codeCounts.set(c, (codeCounts.get(c) || 0) + 1);
    }
  }
  const topCode =
    Array.from(codeCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ||
    reports[0]!.exam.courseCode ||
    reports[0]!.exam.subject ||
    'FE';

  const shortNames = reports
    .map((r) => r.exam.title.trim())
    .filter(Boolean)
    .slice(0, 3);
  const combinedTitle =
    topCode !== 'FE'
      ? `${topCode} — Tổng hợp ${reports.length} file (${mergedQuestions.length} câu)`
      : `Tổng hợp ${reports.length} file: ${shortNames.join(' + ')}`.slice(0, 110);

  const dupAnalysis = findDuplicateQuestionGroups(mergedQuestions);

  const mergedRawText = reports
    .map(
      (r, idx) =>
        `===== FILE ${idx + 1}: ${r.exam.title} (${r.exam.questions.length} câu) =====\n${(r.rawExtractedText || '').replace(/\uFEFF/g, '').replace(/\r\n/g, '\n')}`
    )
    .join('\n\n');

  const mergedExam: Exam = {
    id: `exam_merged_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    title: combinedTitle,
    description: `Gộp từ ${reports.length} tệp (${shortNames.join(', ')}) — ${mergedQuestions.length} câu hỏi${
      dupAnalysis.duplicateCount > 0 ? `, phát hiện ${dupAnalysis.duplicateCount} câu trùng` : ''
    }`,
    subject: topCode,
    courseCode: topCode,
    sourceType: reports[0]!.exam.sourceType || 'txt',
    durationMinutes: reports[0]!.exam.durationMinutes || 60,
    totalQuestions: mergedQuestions.length,
    createdAt: now,
    updatedAt: now,
    questions: mergedQuestions,
  };

  return {
    exam: mergedExam,
    warnings,
    rawExtractedText: mergedRawText,
    duplicateCount: dupAnalysis.duplicateCount,
    sourceFilesCount: reports.length,
  };
}

export class DocumentParserService {
  private canUseWorker(): boolean {
    return typeof window !== 'undefined' && typeof Worker !== 'undefined';
  }

  /**
   * Runs a single binary parse (DOCX/PDF) inside a dedicated short-lived Worker
   * so multiple files can parse concurrently without clobbering shared message handlers.
   */
  private parseInDedicatedWorker(payload: ParserWorkerPayload): Promise<ParserWorkerResult> {
    return new Promise<ParserWorkerResult>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = new Worker(
          new URL('../../../workers/document-parser.worker.ts', import.meta.url),
          { type: 'module' }
        );
      } catch (err) {
        reject(err);
        return;
      }

      const cleanup = () => {
        clearTimeout(timeout);
        worker.terminate();
      };

      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Quá thời gian bóc tách tài liệu ${payload.fileName} (30s).`));
      }, 30000);

      worker.onmessage = (e: MessageEvent<ParserWorkerResult>) => {
        cleanup();
        resolve(e.data);
      };
      worker.onerror = (err) => {
        cleanup();
        reject(err);
      };

      worker.postMessage(payload, [payload.fileBuffer]);
    });
  }

  /**
   * Parse uploaded File (.docx, .pdf, .txt, .csv, .tsv, .json) and return Exam + Warnings Report
   */
  async parseFileWithReport(
    file: File,
    subjectHint?: string,
    onProgress?: (percent: number, status: string) => void
  ): Promise<ParseExamReportResult> {
    if (!file || file.size === 0) {
      throw new Error(`Tệp "${file?.name || 'không tên'}" rỗng (0 byte).`);
    }

    const ext = (file.name.split('.').pop()?.toLowerCase() || 'txt') as ExamSourceType;
    onProgress?.(15, `Đang đọc tệp ${file.name}...`);

    // Direct JSON exam backup import
    if (ext === 'json') {
      const jsonText = (await file.text()).replace(/^\uFEFF/, '');
      let parsed: Partial<Exam> & { exams?: Exam[] };
      try {
        parsed = JSON.parse(jsonText) as Partial<Exam> & { exams?: Exam[] };
      } catch {
        throw new Error(`Tệp JSON "${file.name}" bị hỏng hoặc sai cú pháp.`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('File JSON không chứa danh sách câu hỏi hợp lệ.');
      }
      const target: Partial<Exam> | undefined = Array.isArray(parsed.questions)
        ? parsed
        : Array.isArray(parsed.exams) && parsed.exams[0]
          ? parsed.exams[0]
          : undefined;

      if (!target || !Array.isArray(target.questions) || target.questions.length === 0) {
        throw new Error('File JSON không chứa danh sách câu hỏi hợp lệ.');
      }

      const validQuestions = target.questions
        .filter((q): q is Exam['questions'][number] => Boolean(q && typeof q === 'object' && typeof q.text === 'string'))
        .map((q, idx) => ({
          ...q,
          id: typeof q.id === 'string' && q.id.trim() ? q.id : `q_json_${idx + 1}_${Date.now()}`,
          index: idx + 1,
          options: Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : [],
          correctAnswer: Array.isArray(q.correctAnswer)
            ? q.correctAnswer.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0)
            : [],
        }));

      if (validQuestions.length === 0) {
        throw new Error('File JSON không chứa câu hỏi hợp lệ nào.');
      }

      const now = new Date().toISOString();
      const courseCode =
        target.courseCode || detectFptCourseCode(target.title || file.name) || target.subject || 'FE';
      const exam: Exam = {
        id: target.id || `exam_json_${Date.now()}`,
        title: target.title || file.name.replace(/\.json$/i, ''),
        description: target.description || `Nhập từ file JSON (${validQuestions.length} câu)`,
        subject: courseCode,
        courseCode,
        sourceType: 'json',
        durationMinutes:
          typeof target.durationMinutes === 'number' && Number.isFinite(target.durationMinutes) && target.durationMinutes >= 0
            ? target.durationMinutes
            : 60,
        totalQuestions: validQuestions.length,
        createdAt: target.createdAt || now,
        updatedAt: now,
        questions: validQuestions,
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

      const dup = findDuplicateQuestionGroups(exam.questions);
      onProgress?.(100, 'Nhập file JSON hoàn tất!');
      return {
        exam,
        warnings,
        rawExtractedText: jsonText,
        duplicateCount: dup.duplicateCount,
        sourceFilesCount: 1,
      };
    }

    const fileBuffer = await file.arrayBuffer();
    onProgress?.(40, `Đang bóc tách câu hỏi & đáp án (${file.name})...`);

    let result: ParserWorkerResult;

    if (this.canUseWorker() && (ext === 'docx' || ext === 'pdf')) {
      try {
        result = await this.parseInDedicatedWorker({
          fileBuffer,
          fileName: file.name,
          fileType: 'auto',
          subjectHint,
        });
      } catch (workerErr) {
        console.warn('[Parser Worker Fallback]', workerErr);
        if (ext === 'pdf') {
          const freshBuf = await file.arrayBuffer();
          const pdfText = await parsePdfBuffer(freshBuf);
          const parsed = tokenizeExamDocument(pdfText, file.name, subjectHint);
          result = { success: true, ...parsed, rawExtractedText: pdfText };
        } else {
          throw workerErr;
        }
      }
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

    const dup = findDuplicateQuestionGroups(exam.questions);
    onProgress?.(100, 'Hoàn tất phân tích!');
    return {
      exam,
      warnings: result.warnings || [],
      rawExtractedText: result.rawExtractedText,
      duplicateCount: dup.duplicateCount,
      sourceFilesCount: 1,
    };
  }

  /**
   * Parses 1 or multiple exam files concurrently, merges them into a unified Exam,
   * and computes duplicate question report for SmartReviewEditor.
   */
  async parseMultipleFilesWithReport(
    files: File[],
    subjectHint?: string,
    onProgress?: (percent: number, status: string) => void
  ): Promise<ParseExamReportResult> {
    if (files.length === 0) {
      throw new Error('Không có tệp nào được chọn.');
    }
    if (files.length === 1) {
      return this.parseFileWithReport(files[0]!, subjectHint, onProgress);
    }

    onProgress?.(10, `Đang phân tích song song ${files.length} tệp đề thi...`);
    let completed = 0;

    const settled = await Promise.all(
      files.map(async (f) => {
        const res = await this.parseFileWithReport(f, subjectHint);
        completed++;
        const pct = Math.min(90, 15 + Math.round((completed / files.length) * 75));
        onProgress?.(pct, `Đã đọc ${completed}/${files.length} tệp (${f.name})...`);
        return res;
      })
    );

    onProgress?.(95, 'Đang gộp câu hỏi & quét trùng lặp...');
    const merged = mergeParsedExamReports(settled);
    onProgress?.(
      100,
      `Đã gộp ${merged.exam.questions.length} câu từ ${files.length} tệp${
        merged.duplicateCount ? ` (${merged.duplicateCount} câu trùng)` : ''
      }!`
    );
    return merged;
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

    const dup = findDuplicateQuestionGroups(exam.questions);
    return {
      exam,
      warnings: parsed.warnings,
      rawExtractedText: rawText,
      duplicateCount: dup.duplicateCount,
      sourceFilesCount: 1,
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
