import { describe, it, expect } from 'vitest';
import {
  tokenizeExamDocument,
  convertDocxHtmlToText,
  normalizeInlineOptions,
  convertOmmlToLatex,
} from '../../workers/document-parser.worker';

describe('Document Parser Engine (FPT FE Core Tokenizer)', () => {
  it('parses standard Vietnamese question format with options and explanation', () => {
    const rawText = `
[TITLE]: PRF192 - Ôn tập ngôn ngữ C
[TIME]: 60

Câu 1: Toán tử nào lấy địa chỉ bộ nhớ của biến trong C?
A. *
B. &
C. ->
D. sizeof
Đáp án: B
Lời giải: Toán tử & trả về địa chỉ của biến trong bộ nhớ.

Câu 2: Hàm nào cấp phát động và khởi tạo toàn bộ byte bằng 0?
A. calloc
B. malloc
C. realloc
D. free
Đáp án: A
Lời giải: calloc(n, size) tự động khởi tạo về 0.
`;

    const result = tokenizeExamDocument(rawText, 'prf192.txt', 'PRF192');
    expect(result.examTitle).toBe('PRF192 - Ôn tập ngôn ngữ C');
    expect(result.durationMinutes).toBe(60);
    expect(result.questions).toHaveLength(2);

    expect(result.questions[0]!.correctAnswer).toEqual([1]);
    expect(result.questions[0]!.explanation).toContain('Toán tử &');
    expect(result.questions[1]!.correctAnswer).toEqual([0]);
  });

  it('parses Q/T/O/A/E tag format with multiple choices', () => {
    const rawText = `
Q: What are the roots of the equation $ x^2 - 25 = 0 $?
T: multiple
O: $ -6 $
O: $ 5 $
O: $ 6 $
O: $ -5 $
A: 1,3
E: Roots are 5 and -5.
`;

    const result = tokenizeExamDocument(rawText, 'math.txt', 'MAE101');
    expect(result.questions).toHaveLength(1);
    const q = result.questions[0]!;
    expect(q.type).toBe('multiple');
    expect(q.options).toHaveLength(4);
    expect(q.correctAnswer).toEqual([1, 3]);
    expect(q.explanation).toBe('Roots are 5 and -5.');
  });

  it('extracts fenced code blocks and metadata', () => {
    const rawText = `
Câu 1: Cho đoạn mã C sau:
\`\`\`c
int a = 10, b = 20;
int *p = &a;
*p = *p + b;
printf("%d", a);
\`\`\`
Kết quả in ra là gì?
A. 10
B. 20
C. 30
D. 0
Đáp án: C
`;

    const result = tokenizeExamDocument(rawText, 'code.txt', 'PRF192');
    expect(result.questions).toHaveLength(1);
    const q = result.questions[0]!;
    expect(q.codeSnippet?.language).toBe('c');
    expect(q.codeSnippet?.code).toContain('int *p = &a;');
    expect(q.correctAnswer).toEqual([2]);
  });

  it('ignores document header preambles and does not create fake questions', () => {
    const rawText = `
FPT UNIVERSITY - FINAL EXAMINATION
SUBJECT: PRF192 - PROGRAMMING FUNDAMENTALS
TIME: 60 MINUTES

Question 1: Which header declares printf()?
A. stdio.h
B. math.h
C. stdlib.h
D. string.h
Answer: A
`;

    const result = tokenizeExamDocument(rawText, 'prf_exam.txt', 'PRF192');
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]!.text).toContain('Which header declares printf()?');
  });

  it('extracts End-of-File answer key table and explanations (A–F & multi-select)', () => {
    const rawText = `
Câu 1: Giao thức tầng vận chuyển hướng kết nối là?
A. UDP
B. TCP
C. ICMP
D. ARP
E. IP

Câu 2: Chọn 2 ngôn ngữ hướng đối tượng:
A. Java
B. C
C. C++
D. Assembly
E. SQL
F. HTML

BẢNG ĐÁP ÁN:
1. B
2. A, C

HƯỚNG DẪN GIẢI CHI TIẾT:
Câu 1: TCP đảm bảo truyền tin tin cậy và hướng kết nối.
Câu 2: Java và C++ hỗ trợ lập trình hướng đối tượng.
`;

    const result = tokenizeExamDocument(rawText, 'nwc203c.txt');
    expect(result.questions).toHaveLength(2);
    expect(result.questions[0]!.correctAnswer).toEqual([1]);
    expect(result.questions[1]!.correctAnswer).toEqual([0, 2]);
    expect(result.questions[1]!.type).toBe('multiple');
    expect(result.questions[0]!.explanation).toContain('TCP');
  });

  it('preserves bold and underlined A–F answers from Word HTML', () => {
    const docxHtml = `
<p>Câu 1: Chọn phương án E đúng:</p>
<p>A. Opt 1</p>
<p>B. Opt 2</p>
<p>C. Opt 3</p>
<p>D. Opt 4</p>
<p><u>E.</u> Correct E</p>

<p>Câu 2: Chọn phương án F đúng:</p>
<p>A. Opt 1</p>
<p>B. Opt 2</p>
<p>C. Opt 3</p>
<p>D. Opt 4</p>
<p>E. Opt 5</p>
<p><strong>F.</strong> Correct F</p>
`;

    const text = convertDocxHtmlToText(docxHtml);
    const result = tokenizeExamDocument(text, 'fe_word.docx');
    expect(result.questions).toHaveLength(2);
    expect(result.questions[0]!.correctAnswer).toEqual([4]);
    expect(result.questions[1]!.correctAnswer).toEqual([5]);
  });

  it('splits inline sequential A–F options without corrupting geometry/prose text', () => {
    const prose = 'Cho tam giác ABC vuông tại A, góc B. Tính độ dài cạnh C.';
    expect(normalizeInlineOptions(prose)).toBe(prose);

    const line6 = 'A. One  B. Two  C. Three  D. Four  E. Five  F. Six';
    expect(normalizeInlineOptions(line6).split('\n')).toEqual([
      'A. One',
      'B. Two',
      'C. Three',
      'D. Four',
      'E. Five',
      'F. Six',
    ]);

    const tightPdf = 'A.stdio.h  B.math.h  C.iostream.h  D.system.in';
    expect(normalizeInlineOptions(tightPdf).split('\n')).toEqual([
      'A.stdio.h',
      'B.math.h',
      'C.iostream.h',
      'D.system.in',
    ]);
  });

  it('converts OMML math XML tags to KaTeX LaTeX', () => {
    expect(convertOmmlToLatex('<m:f><m:num><m:t>1</m:t></m:num><m:den><m:t>x+1</m:t></m:den></m:f>')).toBe(
      '\\frac{1}{x+1}'
    );
    expect(convertOmmlToLatex('<m:sSup><m:e><m:t>x</m:t></m:e><m:sup><m:t>2</m:t></m:sup></m:sSup>')).toBe(
      '{x}^{2}'
    );
    expect(convertOmmlToLatex('<m:rad><m:deg></m:deg><m:e><m:t>x</m:t></m:e></m:rad>')).toBe('\\sqrt{x}');
  });

  it('never falls back to option A when answers are missing and emits missing_answer warnings', () => {
    const rawText = `
Câu 1: Câu này chưa có đáp án:
A. Phương án 1
B. Phương án 2
C. Phương án 3
D. Phương án 4
`;

    const result = tokenizeExamDocument(rawText, 'missing.txt');
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]!.correctAnswer).toEqual([]);
    expect(result.warnings.some((w) => w.type === 'missing_answer' && w.questionIndex === 1)).toBe(true);
  });
});
