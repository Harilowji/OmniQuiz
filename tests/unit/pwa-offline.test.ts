import { describe, it, expect } from 'vitest';
import { getPreloadedSampleExams, getSampleExamByKey, detectFptCourseCode } from '../../src/shared/sample-banks';

describe('Offline FPT FE Sample Banks & Course Code Detection', () => {
  it('loads built-in FPT FE sample exams (PRF192 & DBI202) offline', async () => {
    const samples = await getPreloadedSampleExams();
    expect(samples.length).toBeGreaterThanOrEqual(2);

    const prf = await getSampleExamByKey('fe_sample_prf192');
    expect(prf).toBeDefined();
    expect(prf!.courseCode).toBe('PRF192');
    expect(prf!.questions).toHaveLength(15);
    // Contains multi-select A-F and C code snippets
    expect(prf!.questions.some((q) => q.type === 'multiple' && q.options.length >= 5)).toBe(true);
    expect(prf!.questions.some((q) => Boolean(q.codeSnippet?.code))).toBe(true);

    const dbi = await getSampleExamByKey('fe_sample_dbi202');
    expect(dbi).toBeDefined();
    expect(dbi!.courseCode).toBe('DBI202');
    expect(dbi!.questions).toHaveLength(10);
  });

  it('auto-detects FPT University course codes from filenames and titles', () => {
    expect(detectFptCourseCode('PRF192_FE_SP26.docx')).toBe('PRF192');
    expect(detectFptCourseCode('On tap NWC203c Final.pdf')).toBe('NWC203c');
    expect(detectFptCourseCode('SWE201c Source 300 cau.txt')).toBe('SWE201c');
    expect(detectFptCourseCode('Ôn Tập Tổng Hợp Môn PRF - Studocu.pdf')).toBe('PRF192');
  });
});
