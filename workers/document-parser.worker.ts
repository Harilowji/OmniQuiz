/**
 * workers/document-parser.worker.ts - OmniQuiz FE Document Parser Engine
 * Specialized for FPT University Final Exam (FE) question banks:
 * - Full 2–6 options support (A–F, uppercase & lowercase, inline & multiline)
 * - Accurate multi-select detection ("Choose 2 answers", "Answer: A, C, E", "=> B, D")
 * - Zero silent fallback to option A: missing answers yield correctAnswer: [] + missing_answer warning
 * - Deep DOCX XML extraction (JSZip + Mammoth: bold, underline, color, highlight, OMML math, embedded images)
 * - Clean PDF extraction (pdfjs-dist Y-coordinate grouping + Studocu watermark/header/footer stripping)
 * - Quizlet TSV, CSV, structured CSV, and raw pasted text support
 * - Automatic C/C++, Java, SQL, Python, JS/HTML code block detection
 */

import JSZip from 'jszip';
import type {
  Question,
  QuestionType,
  ParserWorkerPayload,
  ParserWorkerResult,
  ParserWarning,
} from '../src/shared/types';
import { detectFptCourseCode } from '../src/shared/sample-banks';

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
const LETTER_TO_INDEX: Record<string, number> = {
  A: 0,
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
};

// WebWorker message handler (guarded for Node.js / Vitest imports)
if (typeof self !== 'undefined' && typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function') {
  const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

  ctx.onmessage = async (event: MessageEvent<ParserWorkerPayload>) => {
    const { fileBuffer, fileName, fileType, subjectHint } = event.data;

    try {
      if (!fileBuffer || fileBuffer.byteLength === 0) {
        throw new Error(`Tệp "${fileName}" rỗng (0 byte).`);
      }

      let extractedText = '';
      let diagramBlobs: Record<string, string> = {};

      const ext = (fileType === 'auto' ? fileName.split('.').pop()?.toLowerCase() : fileType) || 'txt';

      if (ext === 'docx') {
        const docxResult = await parseDocxWithDiagrams(fileBuffer);
        extractedText = docxResult.text;
        diagramBlobs = docxResult.diagrams;
      } else if (ext === 'pdf') {
        extractedText = await parsePdfBuffer(fileBuffer);
      } else {
        const decoder = new TextDecoder('utf-8');
        extractedText = decoder.decode(fileBuffer).replace(/^\uFEFF/, '');
      }

      const parsed =
        ext === 'csv' || ext === 'tsv'
          ? parseTabularDocument(extractedText, fileName, ext, subjectHint)
          : tokenizeExamDocument(extractedText, fileName, subjectHint, diagramBlobs);

      const result: ParserWorkerResult = {
        success: true,
        examTitle: parsed.examTitle,
        description: parsed.description,
        courseCode: parsed.courseCode,
        durationMinutes: parsed.durationMinutes,
        questions: parsed.questions,
        warnings: parsed.warnings,
        rawExtractedText: extractedText,
        diagramBlobs,
      };

      ctx.postMessage(result);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      ctx.postMessage({
        success: false,
        examTitle: fileName,
        questions: [],
        warnings: [],
        error: `Lỗi bóc tách tài liệu: ${errorMsg}`,
      } as ParserWorkerResult);
    }
  };
}

/**
 * Converts Microsoft Equation OMML (<m:oMath>, <m:oMathPara>) XML into KaTeX LaTeX
 */
export function convertOmmlToLatex(omml: string): string {
  if (!omml) return '';

  const extractInner = (xml: string, tag: string): string => {
    const reg = new RegExp(`<m:${tag}[^>]*>([\\s\\S]*?)<\\/m:${tag}>`, 'i');
    const m = xml.match(reg);
    return m ? (m[1] ?? '') : '';
  };

  let str = omml;
  let prev = '';

  while (prev !== str && str.includes('<m:f')) {
    prev = str;
    str = str.replace(/<m:f[^>]*>([\s\S]*?)<\/m:f>/gi, (_m, inner) => {
      const num = convertOmmlToLatex(extractInner(inner, 'num'));
      const den = convertOmmlToLatex(extractInner(inner, 'den'));
      return `\\frac{${num}}{${den}}`;
    });
  }

  prev = '';
  while (prev !== str && str.includes('<m:rad')) {
    prev = str;
    str = str.replace(/<m:rad[^>]*>([\s\S]*?)<\/m:rad>/gi, (_m, inner) => {
      const deg = convertOmmlToLatex(extractInner(inner, 'deg')).trim();
      const e = convertOmmlToLatex(extractInner(inner, 'e')).trim();
      return deg ? `\\sqrt[${deg}]{${e}}` : `\\sqrt{${e}}`;
    });
  }

  prev = '';
  while (prev !== str && str.includes('<m:sSubSup')) {
    prev = str;
    str = str.replace(/<m:sSubSup[^>]*>([\s\S]*?)<\/m:sSubSup>/gi, (_m, inner) => {
      const e = convertOmmlToLatex(extractInner(inner, 'e')).trim();
      const sub = convertOmmlToLatex(extractInner(inner, 'sub')).trim();
      const sup = convertOmmlToLatex(extractInner(inner, 'sup')).trim();
      return `{${e}}_{${sub}}^{${sup}}`;
    });
  }

  prev = '';
  while (prev !== str && str.includes('<m:sSup')) {
    prev = str;
    str = str.replace(/<m:sSup[^>]*>([\s\S]*?)<\/m:sSup>/gi, (_m, inner) => {
      const e = convertOmmlToLatex(extractInner(inner, 'e')).trim();
      const sup = convertOmmlToLatex(extractInner(inner, 'sup')).trim();
      return `{${e}}^{${sup}}`;
    });
  }

  prev = '';
  while (prev !== str && str.includes('<m:sSub')) {
    prev = str;
    str = str.replace(/<m:sSub[^>]*>([\s\S]*?)<\/m:sSub>/gi, (_m, inner) => {
      const e = convertOmmlToLatex(extractInner(inner, 'e')).trim();
      const sub = convertOmmlToLatex(extractInner(inner, 'sub')).trim();
      return `{${e}}_{${sub}}`;
    });
  }

  str = str.replace(/<m:d[^>]*>([\s\S]*?)<\/m:d>/gi, (_m, inner) => {
    const e = convertOmmlToLatex(extractInner(inner, 'e')).trim();
    return `\\left(${e}\\right)`;
  });

  str = str.replace(/<m:eqArr[^>]*>([\s\S]*?)<\/m:eqArr>/gi, (_m, inner) => {
    const lines = inner
      .split(/<\/m:e>/i)
      .map((part: string) => convertOmmlToLatex(part).trim())
      .filter(Boolean);
    return `\\begin{cases} ${lines.join(' \\\\ ')} \\end{cases}`;
  });

  str = str.replace(/<m:t[^>]*>([^<]*)<\/m:t>/gi, '$1');
  return str.replace(/<[^>]+>/g, '').trim();
}

export function parseDocxRelTargets(relsXml: string): Record<string, string> {
  const relMap: Record<string, string> = {};
  const relRegex = /<Relationship\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = relRegex.exec(relsXml)) !== null) {
    const attrs = m[1] ?? '';
    const idMatch = /\bId="([^"]+)"/i.exec(attrs);
    const targetMatch = /\bTarget="([^"]+)"/i.exec(attrs);
    if (idMatch?.[1] && targetMatch?.[1]) {
      const cleanTarget = targetMatch[1].replace(/^\/+/, '');
      relMap[idMatch[1]] = cleanTarget.startsWith('word/') ? cleanTarget : `word/${cleanTarget}`;
    }
  }
  return relMap;
}

export function injectDocxEmbeddedImageTokens(docXml: string, relMap: Record<string, string>): string {
  const replaceGraphic = (block: string): string => {
    const embedMatch = /(?:r:embed|r:id)="([^"]+)"/i.exec(block);
    const target = embedMatch?.[1] ? relMap[embedMatch[1]] : undefined;
    if (target) {
      return `<w:r><w:t xml:space="preserve"> [EMBEDDED_IMG:${target}] </w:t></w:r>`;
    }
    return block;
  };
  return docXml
    .replace(/<w:drawing\b[\s\S]*?<\/w:drawing>/gi, replaceGraphic)
    .replace(/<w:pict\b[\s\S]*?<\/w:pict>/gi, replaceGraphic);
}

export function extractEmbeddedImgFromChunk(
  chunk: string,
  diagramBlobs?: Record<string, string>
): { cleanedChunk: string; diagramUrl?: string } {
  let diagramUrl: string | undefined;
  const cleanedChunk = chunk.replace(/\[EMBEDDED_IMG:([^\]]+)\]/g, (_full, rawPath: string) => {
    const key = rawPath.trim();
    if (!diagramUrl && diagramBlobs?.[key]) {
      diagramUrl = diagramBlobs[key];
    }
    return '';
  });
  return { cleanedChunk: cleanedChunk.trim(), diagramUrl };
}

/**
 * 1. Parse DOCX via JSZip deep XML run extraction + Mammoth HTML conversion (supports A–F)
 */
async function parseDocxWithDiagrams(
  buffer: ArrayBuffer
): Promise<{ text: string; diagrams: Record<string, string> }> {
  const diagrams: Record<string, string> = {};
  let processedBuffer = buffer;

  let text = '';
  let jsZipFailed = false;
  try {
    const zip = await JSZip.loadAsync(buffer);
    const mediaEntries = Object.keys(zip.files).filter(
      (p) => p.startsWith('word/media/') && !zip.files[p]?.dir
    );

    for (const p of mediaEntries) {
      const file = zip.files[p];
      if (file) {
        const base64 = await file.async('base64');
        const ext = p.split('.').pop()?.toLowerCase() || 'png';
        const mime =
          ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'gif'
              ? 'image/gif'
              : ext === 'webp'
                ? 'image/webp'
                : 'image/png';
        diagrams[p] = `data:${mime};base64,${base64}`;
      }
    }

    const relsEntry = zip.files['word/_rels/document.xml.rels'];
    const relMap = relsEntry ? parseDocxRelTargets(await relsEntry.async('string')) : {};

    const docXmlEntry = zip.files['word/document.xml'];
    if (docXmlEntry) {
      let docXml = await docXmlEntry.async('string');

      if (Object.keys(relMap).length > 0) {
        docXml = injectDocxEmbeddedImageTokens(docXml, relMap);
      }

      docXml = docXml.replace(/<m:oMathPara[^>]*>([\s\S]*?)<\/m:oMathPara>/gi, (_m, inner) => {
        const latex = convertOmmlToLatex(inner);
        return `<w:r><w:t xml:space="preserve"> $${latex}$ </w:t></w:r>`;
      });

      docXml = docXml.replace(/<m:oMath[^>]*>([\s\S]*?)<\/m:oMath>/gi, (_m, inner) => {
        const latex = convertOmmlToLatex(inner);
        return `<w:r><w:t xml:space="preserve"> $${latex}$ </w:t></w:r>`;
      });

      // Detect underlined, highlighted, shaded, or non-black colored option badges A–F
      docXml = docXml.replace(/<w:r(?:[\s>][\s\S]*?)<\/w:r>/gi, (runXml) => {
        const isUnderline = /<w:u(?:\s+[^>]*w:val="(?!none)[^"]*"|\s*\/?>)/i.test(runXml);
        const isHighlight = /<w:highlight(?:\s+[^>]*w:val="(?!none|white)[^"]*")/i.test(runXml);
        const isShading = /<w:shd(?:\s+[^>]*w:fill="(?!auto|none|ffffff|FFFFFF)[^"]*")/i.test(runXml);
        const isColored = /<w:color(?:\s+[^>]*w:val="(?!auto|none|000000|111111|222222|333333)[^"]*")/i.test(runXml);

        if (isUnderline || isHighlight || isShading || isColored) {
          return runXml.replace(
            /(<w:t[^>]*>)(\s*\*?[\(\[]?[A-Fa-f][\)\]\.:\-])/gi,
            '$1[CORRECT_OPT] $2'
          );
        }
        return runXml;
      });

      zip.file('word/document.xml', docXml);
      processedBuffer = await zip.generateAsync({ type: 'arraybuffer' });
    }
  } catch (err) {
    jsZipFailed = true;
    console.warn('[DOCX JSZip Deep Extraction Warning]:', err);
  }

  try {
    const mammoth = await import('mammoth');
    const result = await mammoth.convertToHtml(
      { arrayBuffer: processedBuffer },
      {
        styleMap: ['u => u', 'b => strong', 'i => em', 'strike => s'],
      }
    );
    text = convertDocxHtmlToText(result.value || '');
  } catch (err) {
    console.warn('[DOCX Mammoth Parse Warning] Falling back to text stream:', err);
    const bytes = new Uint8Array(processedBuffer);
    const hasBinaryNull = bytes.subarray(0, 512).some((b) => b === 0);
    const isZipMagic = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (jsZipFailed && (hasBinaryNull || isZipMagic)) {
      throw new Error('Tệp .DOCX bị hỏng hoặc không đúng định dạng Word.');
    }
    const decoder = new TextDecoder('utf-8');
    text = decoder.decode(processedBuffer).replace(/^\uFEFF/, '');
  }

  return { text, diagrams };
}

/**
 * Converts Word Mammoth HTML to structured text preserving A–F bold/underlined/asterisk correct answers
 */
export function convertDocxHtmlToText(html: string): string {
  let processed = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/&nbsp;/gi, ' ');

  processed = processed
    .replace(/<\/td>\s*<td[^>]*>/gi, '\t')
    .replace(/<\/td>/gi, '\t')
    .replace(/<\/tr>/gi, '\n');

  // Bold/underlined full option A–F
  processed = processed.replace(
    /(?:<p>|\n|^|\s*)(?:<u>|<strong>|<b>)\s*(\*?\s*[\(\[]?[A-Fa-f][\)\]\.:\-]\s*[\s\S]*?)(?:<\/u>|<\/strong>|<\/b>)/gi,
    (_match, inner) => `\n[CORRECT_OPT] ${inner}`
  );

  // Bold/underlined option letter only: <u>E</u>. or <strong>F</strong>)
  processed = processed.replace(
    /(?:<p>|\n|^|\s*)(?:<u>|<strong>|<b>)\s*(\*?\s*[\(\[]?[A-Fa-f][\)\]]?)\s*(?:<\/u>|<\/strong>|<\/b>)\s*([\.:\-)])/gi,
    '\n[CORRECT_OPT] $1$2'
  );

  // Asterisk preceding option A–F
  processed = processed.replace(
    /(?:^|\n|\s+)\*\s*([\(\[]?[A-Fa-f][\)\]\.:\-])/gi,
    '\n[CORRECT_OPT] $1'
  );

  return processed.replace(/<[^>]+>/g, '');
}

/**
 * Strips common Studocu / PDF page header & footer noise lines cleanly
 */
export function stripPdfNoiseLines(text: string): string {
  const lines = text.split('\n');
  const cleaned: string[] = [];

  for (const raw of lines) {
    const t = raw.trim();
    if (!t) {
      cleaned.push('');
      continue;
    }

    // Studocu watermarks, download footers, document hashes, page counters
    if (/^Downloaded\s+by\b/i.test(t)) continue;
    if (/\blOMoARcPSD\|\d+/i.test(t)) continue;
    if (/^Studocu\s+is\s+not\s+sponsored\s+or\s+endorsed/i.test(t)) continue;
    if (/^Scan\s+to\s+open\s+on\s+Studocu/i.test(t)) continue;
    if (/^This\s+document\s+is\s+available\s+free\s+of\s+charge\s+on\s+studocu/i.test(t)) continue;
    if (/^\[---\s*Trang\s+\d+\s*---\]$/i.test(t)) continue;
    if (/^(?:Page|Trang)\s+\d+(?:\s*(?:\/|of)\s*\d+)?$/i.test(t)) continue;
    if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(t)) continue;
    // Standalone tiny page number line (e.g. "12")
    if (/^\d{1,3}$/.test(t)) continue;

    // Strip inline Studocu hash if appended to a real line
    const scrubbed = t
      .replace(/\s*lOMoARcPSD\|\d+\s*/gi, ' ')
      .replace(/\s*Downloaded\s+by\s+[^\n]+$/i, '')
      .trim();

    if (scrubbed) cleaned.push(scrubbed);
  }

  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 2. Parse PDF via pdfjs-dist with Y-coordinate line clustering, 2-column detection, and Studocu cleanup
 */
export async function parsePdfBuffer(buffer: ArrayBuffer): Promise<string> {
  try {
    const isNodeRuntime =
      typeof process !== 'undefined' &&
      Boolean(process.versions?.node) &&
      typeof Worker === 'undefined';
    const legacySpec = ['pdfjs-dist', 'legacy', 'build', 'pdf.mjs'].join('/');
    const pdfjs = isNodeRuntime
      ? ((await import(/* @vite-ignore */ legacySpec)) as typeof import('pdfjs-dist'))
      : await import('pdfjs-dist');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      useSystemFonts: true,
    });
    const pdf = await loadingTask.promise;
    const pagesOut: string[] = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();

      interface PositionedItem {
        str: string;
        x: number;
        y: number;
        height: number;
        width: number;
        hasEOL: boolean;
      }

      const items: PositionedItem[] = [];
      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string') {
          const transform = (item.transform as number[]) || [1, 0, 0, 1, 0, 0];
          const height =
            Math.abs(transform[3] ?? 12) || (item as unknown as { height?: number }).height || 12;
          items.push({
            str: item.str,
            x: transform[4] ?? 0,
            y: transform[5] ?? 0,
            height,
            width: (item as unknown as { width?: number }).width || 0,
            hasEOL: !!(item as unknown as { hasEOL?: boolean }).hasEOL,
          });
        }
      }

      if (items.length === 0) continue;

      const xs = items.map((it) => it.x);
      const minX = Math.min(...xs, 0);
      const maxX = Math.max(...xs, 600);
      const midX = (minX + maxX) / 2;
      const gutterWidth = Math.max(20, (maxX - minX) * 0.08);
      const gutterLeft = midX - gutterWidth / 2;
      const gutterRight = midX + gutterWidth / 2;

      const leftItems = items.filter((it) => it.x + it.width <= gutterRight);
      const rightItems = items.filter((it) => it.x >= gutterLeft);
      const crossingItems = items.filter((it) => it.x < gutterLeft && it.x + it.width > gutterRight);

      const isTwoColumn =
        items.length >= 24 &&
        crossingItems.length <= items.length * 0.04 &&
        leftItems.length >= items.length * 0.25 &&
        rightItems.length >= items.length * 0.25;

      const columnGroups: PositionedItem[][] = isTwoColumn ? [leftItems, rightItems] : [items];
      const pageLines: string[] = [];

      for (const columnItems of columnGroups) {
        columnItems.sort((a, b) => b.y - a.y || a.x - b.x);

        let currentLineItems: PositionedItem[] = [];
        let currentLineY: number | null = null;
        let currentLineAvgHeight = 12;

        for (const it of columnItems) {
          if (!it.str && !it.hasEOL) continue;

          const dynamicTolerance = Math.max(4.0, currentLineAvgHeight * 0.55);
          const isCloseY = currentLineY !== null && Math.abs(currentLineY - it.y) <= dynamicTolerance;

          const prevItem = currentLineItems[currentLineItems.length - 1];
          const isSubOrSup =
            prevItem &&
            it.height < currentLineAvgHeight * 0.78 &&
            currentLineY !== null &&
            Math.abs(currentLineY - it.y) <= currentLineAvgHeight * 0.95 &&
            it.x - (prevItem.x + prevItem.width) <= currentLineAvgHeight * 0.85;

          if (currentLineY === null || isCloseY || isSubOrSup) {
            currentLineItems.push(it);
            if (currentLineY === null) {
              currentLineY = it.y;
              currentLineAvgHeight = it.height || 12;
            } else {
              currentLineAvgHeight =
                (currentLineAvgHeight * (currentLineItems.length - 1) + (it.height || 12)) /
                currentLineItems.length;
            }
          } else {
            currentLineItems.sort((a, b) => a.x - b.x);
            const lineStr = assembleLineText(currentLineItems);
            if (lineStr.trim()) pageLines.push(lineStr);

            currentLineItems = [it];
            currentLineY = it.y;
            currentLineAvgHeight = it.height || 12;
          }

          if (it.hasEOL) {
            currentLineItems.sort((a, b) => a.x - b.x);
            const lineStr = assembleLineText(currentLineItems);
            if (lineStr.trim()) pageLines.push(lineStr);
            currentLineItems = [];
            currentLineY = null;
            currentLineAvgHeight = 12;
          }
        }

        if (currentLineItems.length > 0) {
          currentLineItems.sort((a, b) => a.x - b.x);
          const lineStr = assembleLineText(currentLineItems);
          if (lineStr.trim()) pageLines.push(lineStr);
        }
      }

      pagesOut.push(pageLines.join('\n'));
    }

    return stripPdfNoiseLines(pagesOut.join('\n'));
  } catch (err) {
    console.warn('[PDF Parse Warning] Falling back to text stream:', err);
    const bytes = new Uint8Array(buffer);
    const header = new TextDecoder('ascii').decode(bytes.subarray(0, 8));
    const hasBinaryNull = bytes.subarray(0, 512).some((b) => b === 0);
    if (header.startsWith('%PDF-') || hasBinaryNull) {
      throw new Error('Tệp .PDF bị hỏng, không đọc được văn bản hoặc đang đặt mật khẩu.');
    }
    const decoder = new TextDecoder('utf-8');
    return stripPdfNoiseLines(decoder.decode(buffer).replace(/^\uFEFF/, ''));
  }
}

function assembleLineText(items: Array<{ str: string; x: number; y: number; width: number }>): string {
  let result = '';
  for (let i = 0; i < items.length; i++) {
    const cur = items[i]!;
    if (i > 0) {
      const prev = items[i - 1]!;
      const gap = cur.x - (prev.x + prev.width);
      const needsSpace = !prev.str.endsWith(' ') && !cur.str.startsWith(' ');
      if (gap > 25) {
        result += '\t';
      } else if (gap > 1.8 && needsSpace) {
        result += ' ';
      }
    }
    result += cur.str;
  }
  return result;
}

/**
 * 3. Pre-normalize inline options supporting 2–6 options (A–F) in ascending order
 * Supports both spaced ("A. 1  B. 2") and tight PDF ("A.stdio.h  B.math.h") layouts.
 */
export function normalizeInlineOptions(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const normalizedLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      normalizedLines.push(line);
      continue;
    }

    // Must start with an option marker A–E (uppercase allows tight "A.stdio.h", lowercase requires space)
    const startMatch = trimmed.match(
      /^\s*(?:\[CORRECT_OPT\]\s*)?\*?(?:[\(\[]?([A-E])[\)\]\.:\-]\s*|[\(\[]?([a-e])[\)\]\.:\-]\s+)/
    );
    const matchedStartLetter = startMatch?.[1] || startMatch?.[2];
    if (!startMatch || !matchedStartLetter) {
      normalizedLines.push(line);
      continue;
    }

    const startLetter = matchedStartLetter.toUpperCase();
    const startIdx = LETTER_TO_INDEX[startLetter];
    if (startIdx === undefined) {
      normalizedLines.push(line);
      continue;
    }

    // Find ascending sequential anchors starting from startIdx + 1 up to F (index 5)
    const splitPoints: number[] = [0];
    let searchFrom = startMatch[0].length;

    for (let nextIdx = startIdx + 1; nextIdx < OPTION_LETTERS.length; nextIdx++) {
      const letter = OPTION_LETTERS[nextIdx]!;
      const rest = trimmed.slice(searchFrom);
      const re = new RegExp(
        `(?<=[^\\s])(?:\\s{2,}|\\t|\\s+)(?:\\[CORRECT_OPT\\]\\s*)?\\*?(?:[\\(\\[]?${letter}[\\)\\]\\.\\:\\-]\\s*|[\\(\\[]?${letter.toLowerCase()}[\\)\\]\\.\\:\\-]\\s+)`
      );
      const m = re.exec(rest);
      if (m && m.index >= 0) {
        const absPos = searchFrom + m.index;
        splitPoints.push(absPos);
        searchFrom = absPos + m[0].length;
      } else {
        break;
      }
    }

    if (splitPoints.length >= 2) {
      for (let i = 0; i < splitPoints.length; i++) {
        const segStart = splitPoints[i]!;
        const segEnd = i + 1 < splitPoints.length ? splitPoints[i + 1]! : trimmed.length;
        const piece = trimmed.slice(segStart, segEnd).trim();
        if (piece) normalizedLines.push(piece);
      }
    } else {
      normalizedLines.push(line);
    }
  }

  return normalizedLines.join('\n');
}

export interface EndOfFileExtractionResult {
  answerMap: Map<number, number[]>;
  explanationMap: Map<number, string>;
  cleanText: string;
}

/**
 * Parses answer letter lists supporting A–F and multiple answers:
 * e.g. "A, C, E", "B D", "BDF", "A & C", "A and D"
 */
export function parseLetterAnswerIndices(raw: string): number[] {
  if (!raw) return [];
  const cleaned = raw
    .replace(/\b(?:and|và)\b/gi, ',')
    .replace(/[;&+/]/g, ',')
    .toUpperCase();

  // Extract individual tokens or packed A-F letters
  const lettersOnly = cleaned.replace(/[^A-F]/g, '');
  if (!lettersOnly) return [];

  const unique = Array.from(
    new Set(
      lettersOnly
        .split('')
        .map((ch) => LETTER_TO_INDEX[ch])
        .filter((idx): idx is number => idx !== undefined)
    )
  ).sort((a, b) => a - b);

  return unique;
}

/**
 * 4. End-of-File Answer Key & Explanation Extractor (supports A–F & multi-select)
 */
export function extractEndOfFileAnswerKey(rawText: string): EndOfFileExtractionResult {
  const answerMap = new Map<number, number[]>();
  const explanationMap = new Map<number, string>();

  const tableHeaderRegex =
    /(?:^|\n)\s*(?:BẢNG\s+(?:TRA\s+|TỔNG\s+HỢP\s+)?ĐÁP\s*ÁN|ĐÁP\s*ÁN(?:\s+(?:CHI\s+TIẾT|TRẮC\s+NGHIỆM|CÁC\s+CÂU|THAM\s+KHẢO|ĐỀ\s+THI))?|ANSWER\s+KEY|KEY\s+ĐÁP\s*ÁN|KEYS|HƯỚNG\s+DẪN\s+GIẢI(?:\s+CHI\s+TIẾT)?|LỜI\s+GIẢI\s+CHI\s+TIẾT)\s*[:\-\—\–]?\s*(?:\n|$)/i;

  const match = rawText.match(tableHeaderRegex);
  if (!match || match.index === undefined) {
    return { answerMap, explanationMap, cleanText: rawText };
  }

  const tableStart = match.index;
  const tableText = rawText.substring(tableStart);

  // 1. Check 2-row table grid ("Câu: 1 2 3" / "Đ/A: A BD F")
  const gridRows = tableText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let parsedFromGrid = false;

  for (let r = 0; r < gridRows.length - 1; r++) {
    const row1 = gridRows[r]!;
    const row2 = gridRows[r + 1]!;
    if (
      /(?:^|[|\s])(?:Câu|Q|No)\b/i.test(row1) &&
      /(?:^|[|\s])(?:Đ\/?A|Đáp\s*án|Key|Ans)\b/i.test(row2)
    ) {
      const qNums = (row1.match(/\b\d+\b/g) || []).map(Number);
      const ansTokens = row2
        .replace(/^(?:Đ\/?A|Đáp\s*án|Key|Ans)[:\s|]*/i, '')
        .match(/\b[A-F]{1,6}\b/gi) || [];
      if (qNums.length > 0 && qNums.length === ansTokens.length) {
        for (let k = 0; k < qNums.length; k++) {
          const indices = parseLetterAnswerIndices(ansTokens[k]!);
          if (indices.length > 0) answerMap.set(qNums[k]!, indices);
        }
        parsedFromGrid = true;
        r++;
      }
    }
  }

  // 2. Match pairs: "1. A", "1: A, C, E", "2-BD", "Câu 3: F", "4 => A, D"
  const itemRegex =
    /(?:(?:Câu|Question|Q)\s*)?\b(\d+)\s*(?:[:.\-=)]+|=>)\s*([A-Fa-f](?:[\s,/&+]*[A-Fa-f])*)(?=\s|$|;|\n|\b\d+)/gi;
  let itemMatch: RegExpExecArray | null;
  let pairCount = 0;

  while ((itemMatch = itemRegex.exec(tableText)) !== null) {
    const qNum = parseInt(itemMatch[1] ?? '', 10);
    const indices = parseLetterAnswerIndices(itemMatch[2] ?? '');
    if (!isNaN(qNum) && indices.length > 0 && !answerMap.has(qNum)) {
      answerMap.set(qNum, indices);
      pairCount++;
    }
  }

  // 3. Extract detailed explanations if present
  const expSectionMatch = tableText.match(
    /(?:HƯỚNG\s+DẪN\s+GIẢI(?:\s+CHI\s+TIẾT)?|LỜI\s+GIẢI\s+CHI\s+TIẾT)[\s\S]*$/i
  );
  if (expSectionMatch) {
    const expText = expSectionMatch[0];
    const expItemRegex =
      /(?:^|\n)\s*(?:(?:Câu\s*hỏi|Câu|Question|Bài)\s*(\d+)[:.\s/—–\)-]+|\b(\d+)[\.:\)]\s+)([\s\S]*?)(?=(?:\n\s*(?:(?:Câu\s*hỏi|Câu|Question|Bài)\s*\d+|\d+[\.:\)])|$))/gi;
    let expItem: RegExpExecArray | null;
    while ((expItem = expItemRegex.exec(expText)) !== null) {
      const qNum = parseInt(expItem[1] || expItem[2] || '', 10);
      const detail = (expItem[3] ?? '').trim();
      if (!isNaN(qNum) && detail) {
        explanationMap.set(qNum, detail);
      }
    }
  }

  const isReasonable =
    rawText.length < 3000 || tableStart >= rawText.length * 0.4 || pairCount >= 2 || parsedFromGrid;

  if (isReasonable && answerMap.size > 0) {
    return {
      answerMap,
      explanationMap,
      cleanText: rawText.substring(0, tableStart).trim(),
    };
  }

  return { answerMap, explanationMap, cleanText: rawText };
}

/**
 * Detects multi-select expected count hints in question text:
 * e.g. "(Choose 2 answers)", "Select three", "Chọn 2 đáp án", "(Pick 3)"
 */
export function detectExpectedAnswerCount(questionText: string): number | undefined {
  const wordToNum: Record<string, number> = {
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    hai: 2,
    ba: 3,
    bốn: 4,
  };

  const numMatch = questionText.match(
    /(?:choose|select|pick|check|chọn)\s+(?:the\s+)?(?:best\s+)?(\d+|two|three|four|five|hai|ba|bốn)\b(?:\s+(?:correct\s+)?(?:answers?|options?|statements?|choices?|đáp\s*án|phương\s*án|ý))?/i
  );
  if (numMatch?.[1]) {
    const raw = numMatch[1].toLowerCase();
    const parsed = wordToNum[raw] ?? parseInt(raw, 10);
    if (!isNaN(parsed) && parsed >= 2 && parsed <= 6) return parsed;
  }

  return undefined;
}

/**
 * Automatically detects unfenced C/C++, Java, SQL, Python, JS/HTML code blocks inside question stems.
 */
export function detectAndExtractCodeSnippet(
  questionText: string
): { cleanedText: string; codeSnippet?: { code: string; language: string } } {
  // 1. If explicit markdown fenced block already exists, extract metadata and keep fenced block in text
  const fenced = questionText.match(/```([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/);
  if (fenced?.[2]) {
    return {
      cleanedText: questionText,
      codeSnippet: {
        language: fenced[1]?.trim().toLowerCase() || inferCodeLanguage(fenced[2]),
        code: fenced[2].trim(),
      },
    };
  }

  const lines = questionText.split('\n');
  if (lines.length < 2) {
    // Check single-line SQL query embedded in text
    const inlineSql = questionText.match(/\b(SELECT\s+.+\s+FROM\s+[A-Za-z0-9_]+(?:\s+(?:WHERE|JOIN|GROUP\s+BY|HAVING|ORDER\s+BY)[^?\n]*)?;?)/i);
    if (inlineSql?.[1] && inlineSql[1].length >= 22) {
      return {
        cleanedText: questionText,
        codeSnippet: { language: 'sql', code: inlineSql[1].trim() },
      };
    }
    return { cleanedText: questionText };
  }

  // Score each line for programming syntax likelihood
  const isCodeLine = (line: string): boolean => {
    const t = line.trim();
    if (!t) return false;
    if (/^#include\s*<[^>]+>/i.test(t)) return true;
    if (/^(?:int|void|char|float|double|long|struct|typedef|public|private|protected|class|interface|import|package|def|function|const|let|var|return|for|while|if|else|switch|case|SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|FROM|WHERE|GROUP\s+BY|HAVING|ORDER\s+BY|JOIN)\b/i.test(t)) {
      return true;
    }
    if (/\b(?:printf|scanf|malloc|calloc|free|strlen|strcmp|System\.out\.println|console\.log|cout\s*<<|cin\s*>>)\s*\(/i.test(t)) {
      return true;
    }
    if (/^[{}();]+$/.test(t)) return true;
    if (/[;{}]$/.test(t) && /[=+\-*/<>()[\]]/.test(t)) return true;
    if (/^<\/?(?:html|head|body|div|span|script|table|form|input|ul|li|p|a|h[1-6])\b/i.test(t)) return true;
    return false;
  };

  // Find longest contiguous block of code-like lines (allowing 1 blank line inside)
  let bestStart = -1;
  let bestEnd = -1;
  let runStart = -1;
  let codeLineCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (isCodeLine(l)) {
      if (runStart === -1) runStart = i;
      codeLineCount++;
      if (i - runStart >= bestEnd - bestStart && codeLineCount >= 2) {
        bestStart = runStart;
        bestEnd = i;
      }
    } else if (l.trim() === '' && runStart !== -1 && i + 1 < lines.length && isCodeLine(lines[i + 1]!)) {
      continue;
    } else {
      runStart = -1;
      codeLineCount = 0;
    }
  }

  if (bestStart !== -1 && bestEnd - bestStart >= 1) {
    const codeLines = lines.slice(bestStart, bestEnd + 1);
    const code = codeLines.join('\n').trim();
    const language = inferCodeLanguage(code);

    const before = lines.slice(0, bestStart).join('\n').trim();
    const after = lines.slice(bestEnd + 1).join('\n').trim();
    const cleanedParts = [before, after].filter(Boolean);
    const cleanedText = cleanedParts.join('\n').trim() || questionText;

    return {
      cleanedText,
      codeSnippet: { code, language },
    };
  }

  return { cleanedText: questionText };
}

function inferCodeLanguage(code: string): string {
  if (/#include|printf\s*\(|scanf\s*\(|malloc\s*\(|int\s+main\s*\(/i.test(code)) return 'c';
  if (/public\s+class|System\.out\.|private\s+\w+\s+\w+;|extends\s+\w+/i.test(code)) return 'java';
  if (/\bSELECT\b[\s\S]*\bFROM\b|\bCREATE\s+TABLE\b|\bINSERT\s+INTO\b/i.test(code)) return 'sql';
  if (/^\s*def\s+\w+\s*\(|print\s*\(.*\)\s*$|elif\s+/m.test(code)) return 'python';
  if (/<\/?(?:div|html|body|table|form|script)\b/i.test(code)) return 'html';
  if (/\b(?:const|let|var|function)\b|console\.log|=>/.test(code)) return 'javascript';
  return 'c';
}

/**
 * RFC-4180 compliant CSV/TSV line splitter handling quoted commas, tabs, and escaped quotes
 */
export function splitDelimitedRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Detects if raw pasted text looks like Quizlet TSV or semicolon-separated flashcards/MCQ rows.
 */
export function looksLikeQuizletOrTabular(text: string): 'tsv' | 'csv' | 'semi' | null {
  const nonEmpty = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmpty.length < 2) return null;

  // Avoid mistaking standard numbered exam text ("Question 1: ...") for tabular data
  const numberedLines = nonEmpty.filter((l) => /^(?:Câu|Question|Bài|Q)\s*\d+/i.test(l)).length;
  const tabLines = nonEmpty.filter((l) => l.includes('\t')).length;
  if (tabLines >= Math.max(2, Math.floor(nonEmpty.length * 0.6))) {
    return 'tsv';
  }

  if (numberedLines >= 2) return null;

  // Semicolon Quizlet export (term;definition) without C/Java code semicolons
  const hasCodeHints = /#include|int\s+main|printf\(|public\s+class|\{[\s\S]*\}/.test(text);
  if (!hasCodeHints) {
    const semiLines = nonEmpty.filter((l) => l.split(';').length === 2).length;
    if (semiLines >= Math.max(2, Math.floor(nonEmpty.length * 0.7))) {
      return 'semi';
    }
  }

  return null;
}

/**
 * Parses CSV / TSV / Quizlet exports into structured OmniQuiz FE questions.
 * Supports:
 * 1) Structured CSV/TSV with header (Question, A, B, C, D, [E], [F], Answer, [Explanation])
 * 2) Quizlet MCQ rows: "<question + A/B/C/D options>\t<answer letter(s) or answer text>"
 * 3) Quizlet Term/Definition pairs: "<term>\t<definition>" -> builds 2–4 option quiz + flashcard
 */
export function parseTabularDocument(
  rawText: string,
  fileName: string,
  format: 'csv' | 'tsv' | 'semi',
  subjectHint?: string
): {
  examTitle: string;
  description: string;
  courseCode?: string;
  durationMinutes: number;
  questions: Question[];
  warnings: ParserWarning[];
  rawText: string;
} {
  const clean = rawText
    .replace(/\uFEFF/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
  const delimiter = format === 'tsv' ? '\t' : format === 'semi' ? ';' : ',';

  // Merge multiline quoted cells for CSV/TSV safely
  const logicalRows: string[] = [];
  let buffer = '';
  let quoteCount = 0;
  for (const rawLine of clean.split('\n')) {
    if (!buffer && !rawLine.trim()) continue;
    buffer = buffer ? `${buffer}\n${rawLine}` : rawLine;
    quoteCount += (rawLine.match(/"/g) || []).length;
    if (quoteCount % 2 === 0) {
      logicalRows.push(buffer);
      buffer = '';
      quoteCount = 0;
    }
  }
  if (buffer.trim()) logicalRows.push(buffer);

  const parsedRows = logicalRows
    .map((r) => splitDelimitedRow(r, delimiter))
    .filter((cols) => cols.some((c) => c.length > 0));

  const examTitle = fileName.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ').trim() || 'Quizlet / CSV Exam';
  const courseCode = subjectHint || detectFptCourseCode(examTitle);
  const questions: Question[] = [];
  const warnings: ParserWarning[] = [];

  if (parsedRows.length === 0) {
    return {
      examTitle,
      description: 'Không có dữ liệu câu hỏi.',
      courseCode,
      durationMinutes: 30,
      questions,
      warnings,
      rawText: clean,
    };
  }

  // Case 1: Structured MCQ spreadsheet (header row contains Question + Option/A/B + Answer)
  const firstRowLower = parsedRows[0]!.map((c) => c.toLowerCase().trim());
  const isStructuredHeader =
    parsedRows[0]!.length >= 4 &&
    (firstRowLower.some((h) => /^(?:question|câu hỏi|prompt|stem)$/.test(h)) ||
      (firstRowLower.includes('a') && firstRowLower.includes('b')));

  if (isStructuredHeader) {
    const qCol = firstRowLower.findIndex((h) => /question|câu|prompt|stem|nội dung/.test(h));
    const ansCol = firstRowLower.findIndex((h) => /answer|đáp án|key|correct/.test(h));
    const expCol = firstRowLower.findIndex((h) => /explain|explanation|giải thích|lời giải/.test(h));

    const optCols: number[] = [];
    firstRowLower.forEach((h, i) => {
      if (/^(?:option\s*)?[a-f]$|^opt[1-6]$|^đáp án [a-f]$/.test(h)) {
        optCols.push(i);
      }
    });

    for (let r = 1; r < parsedRows.length; r++) {
      const row = parsedRows[r]!;
      const qIdx = questions.length + 1;
      const rawQ = row[qCol >= 0 ? qCol : 0] || '';
      if (!rawQ.trim()) continue;

      const options =
        optCols.length >= 2
          ? optCols.map((c) => row[c] || '').filter((v) => v.length > 0)
          : row.slice(1, ansCol > 1 ? ansCol : Math.min(row.length, 7)).filter((v) => v.length > 0);

      const rawAns = ansCol >= 0 ? row[ansCol] || '' : '';
      let correctAnswer = parseLetterAnswerIndices(rawAns).filter((i) => i < options.length);
      if (correctAnswer.length === 0 && rawAns.trim()) {
        // Try matching answer text against options
        const matchedIdx = options.findIndex(
          (o) => o.trim().toLowerCase() === rawAns.trim().toLowerCase()
        );
        if (matchedIdx >= 0) correctAnswer = [matchedIdx];
      }

      const { cleanedText, codeSnippet } = detectAndExtractCodeSnippet(rawQ.trim());
      const expectedAnswerCount =
        detectExpectedAnswerCount(cleanedText) ??
        (correctAnswer.length > 1 ? correctAnswer.length : undefined);
      const qType: QuestionType =
        correctAnswer.length > 1 || (expectedAnswerCount ?? 1) > 1 ? 'multiple' : 'single';

      if (options.length < 2) {
        warnings.push({
          questionIndex: qIdx,
          type: 'missing_options',
          message: `Câu ${qIdx} chỉ có ${options.length} lựa chọn.`,
        });
      }
      if (correctAnswer.length === 0) {
        warnings.push({
          questionIndex: qIdx,
          type: 'missing_answer',
          message: `Câu ${qIdx} chưa xác định được đáp án đúng.`,
        });
      }

      questions.push({
        id: `q_tab_${qIdx}_${Date.now()}_${r}`,
        index: qIdx,
        text: cleanedText,
        type: qType,
        options,
        correctAnswer,
        expectedAnswerCount,
        explanation: expCol >= 0 && row[expCol] ? row[expCol] : undefined,
        subject: courseCode || 'FE',
        codeSnippet,
        rawText: row.join(delimiter),
      });
    }

    return {
      examTitle,
      description: `Nhập từ ${format.toUpperCase()} (${questions.length} câu hỏi)`,
      courseCode,
      durationMinutes: Math.max(15, Math.min(90, questions.length)),
      questions,
      warnings,
      rawText: clean,
    };
  }

  // Case 2: Quizlet 2-column rows (Term -> Definition)
  // Skip header if row 0 is literally "Term,Definition" or "Question,Answer"
  const startRow =
    parsedRows.length > 1 &&
    /^(?:term|question|front|câu hỏi)$/i.test(parsedRows[0]![0] || '') &&
    /^(?:definition|answer|back|đáp án)$/i.test(parsedRows[0]![1] || '')
      ? 1
      : 0;

  const validPairs = parsedRows
    .slice(startRow)
    .filter((cols) => cols.length >= 2 && (cols[0] || '').trim().length > 0);

  const allDefinitions = Array.from(
    new Set(validPairs.map((p) => (p[1] || '').trim()).filter(Boolean))
  );

  validPairs.forEach((cols, idx) => {
    const qNum = idx + 1;
    const term = (cols[0] || '').trim();
    const def = (cols[1] || '').trim();
    const extraExp = (cols[2] || '').trim() || undefined;

    // Check if the Term column already embeds options A./B./C./D. (common FPT Quizlet sets!)
    const embeddedCheck = normalizeInlineOptions(term);
    const hasEmbeddedOpts = /(?:^|\n)\s*[\(\[]?[A-F][\)\]\.:\-]\s+/m.test(embeddedCheck);

    if (hasEmbeddedOpts) {
      const syntheticChunk = `${embeddedCheck}\nAnswer: ${def}`;
      const parsed = parseSingleQuestionChunk(syntheticChunk, qNum, courseCode);
      if (parsed && parsed.options.length >= 2) {
        // If Answer wasn't a letter A-F, match definition text directly against option texts
        if (parsed.correctAnswer.length === 0 && def) {
          const matchIdx = parsed.options.findIndex(
            (o) =>
              o.trim().toLowerCase() === def.toLowerCase() ||
              def.toLowerCase().includes(o.trim().toLowerCase())
          );
          if (matchIdx >= 0) parsed.correctAnswer = [matchIdx];
        }
        if (parsed.correctAnswer.length === 0) {
          warnings.push({
            questionIndex: qNum,
            type: 'missing_answer',
            message: `Câu ${qNum} chưa xác định được đáp án đúng.`,
          });
        }
        delete parsed.hasExplicitAnswer;
        questions.push(parsed);
        return;
      }
    }

    // Standard Quizlet flashcard term -> definition pair: synthesize 3 distractors from sibling definitions
    const { cleanedText, codeSnippet } = detectAndExtractCodeSnippet(term);
    const distractors = allDefinitions.filter((d) => d !== def);
    // Deterministic spread of distractors so tests and reloads are predictable
    const pickedDistractors: string[] = [];
    for (let k = 0; k < distractors.length && pickedDistractors.length < 3; k++) {
      const pick = distractors[(idx + k) % distractors.length]!;
      if (!pickedDistractors.includes(pick)) pickedDistractors.push(pick);
    }

    const options = def ? [def, ...pickedDistractors] : pickedDistractors;
    // Rotate correct answer position deterministically across options so answer isn't always A
    let correctIdx = 0;
    if (options.length > 1 && def) {
      const targetPos = idx % options.length;
      const tmp = options[targetPos]!;
      options[targetPos] = options[0]!;
      options[0] = tmp;
      correctIdx = targetPos;
    }

    const correctAnswer = def ? [correctIdx] : [];
    if (correctAnswer.length === 0) {
      warnings.push({
        questionIndex: qNum,
        type: 'missing_answer',
        message: `Câu ${qNum} chưa có định nghĩa / đáp án.`,
      });
    }

    questions.push({
      id: `q_ql_${qNum}_${Date.now()}_${idx}`,
      index: qNum,
      text: cleanedText,
      type: 'single',
      options: options.length >= 2 ? options : [def || '(Trống)', 'Không đúng'],
      correctAnswer,
      explanation: extraExp,
      subject: courseCode || 'FE',
      codeSnippet,
      rawText: `${term}\t${def}`,
    });
  });

  return {
    examTitle,
    description: `Nhập từ Quizlet / ${format.toUpperCase()} (${questions.length} câu hỏi)`,
    courseCode,
    durationMinutes: Math.max(15, Math.min(60, questions.length)),
    questions,
    warnings,
    rawText: clean,
  };
}

/**
 * 5. Main Heuristic Tokenizer for FPT FE Documents (DOCX, PDF, TXT, Paste)
 */
export function tokenizeExamDocument(
  rawText: string,
  fileName: string,
  subjectHint?: string,
  diagramBlobs?: Record<string, string>
): {
  examTitle: string;
  description: string;
  courseCode?: string;
  durationMinutes: number;
  questions: Question[];
  warnings: ParserWarning[];
  rawText: string;
} {
  const clean = stripPdfNoiseLines(
    rawText
      .replace(/\uFEFF/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[\u00A0\u1680\u180E\u2000-\u200A\u200B\u200C\u200D\u2028\u2029\u202F\u205F\u3000]/g, ' ')
      .trim()
  );

  if (!clean) {
    const fallbackTitle = fileName.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ').trim() || 'Đề ôn tập FE';
    return {
      examTitle: fallbackTitle,
      description: 'Không có nội dung câu hỏi.',
      courseCode: subjectHint || detectFptCourseCode(fileName),
      durationMinutes: 60,
      questions: [],
      warnings: [],
      rawText: '',
    };
  }

  // Auto-detect Quizlet TSV / semicolon format when pasted as plain text
  const tabularKind = looksLikeQuizletOrTabular(clean);
  if (tabularKind) {
    return parseTabularDocument(clean, fileName, tabularKind, subjectHint);
  }

  let examTitle = fileName.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ').trim();
  let description = '';
  let durationMinutes = 60;

  const titleMatch = clean.match(/\[(?:TITLE|TIÊU ĐỀ)\]:\s*([^\n]+)/i);
  if (titleMatch?.[1]) examTitle = titleMatch[1].trim();

  const descMatch = clean.match(/\[(?:DESCRIPTION|MÔ TẢ)\]:\s*([^\n]+)/i);
  if (descMatch?.[1]) description = descMatch[1].trim();

  const timeMatch = clean.match(/\[(?:TIME|THỜI GIAN)\]:\s*(\d+)/i);
  if (timeMatch?.[1]) durationMinutes = parseInt(timeMatch[1], 10);

  const courseCode = subjectHint || detectFptCourseCode(`${examTitle} ${fileName}`);

  let globalPassage: string | undefined;
  const passageMatch = clean.match(
    /(?:Đoạn văn đọc hiểu|Read the following passage|Passage)[:\s]*\n([\s\S]+?)(?=\n\s*(?:(?:Câu|Question|Bài)\s*\d+|\d+[\.:\)\/]))/i
  );
  if (passageMatch?.[1]) {
    globalPassage = passageMatch[1].trim();
  }

  const {
    answerMap: endAnswerKey,
    explanationMap: endExplanationKey,
    cleanText: questionBodyText,
  } = extractEndOfFileAnswerKey(clean);

  const bodyWithNormalizedOptions = normalizeInlineOptions(questionBodyText);

  const questionSplitRegex =
    /(?=(?:\n|^)\s*(?:(?:Câu\s*hỏi|Câu|Question|Bài|Q)\s*\d+[:.\s/—–\)-]+|\d+(?:\([^)]*\))?[.)/>]\s+(?=[A-ZÀ-Ỹa-zà-ỹ$\*0-9(`"#])|Q\d+[:.\s]+))/iu;
  const rawChunks = bodyWithNormalizedOptions.split(questionSplitRegex);

  const questions: Question[] = [];
  const warnings: ParserWarning[] = [];
  let questionCounter = 1;

  for (const chunk of rawChunks) {
    const trimmed = chunk.trim();
    if (!trimmed || trimmed.length < 6) continue;

    const hasQuestionPrefix = /^(?:(?:Câu\s*hỏi|Câu|Question|Bài|Q)\s*\d+|Q\d+|\d+[:.)/>-])/i.test(trimmed);
    const hasOptions = /(?:^[\(\[]?[A-Fa-f][\)\]\.:\-]\s+|^O:|^\[CORRECT_OPT\])/m.test(trimmed);
    if (!hasQuestionPrefix && !hasOptions) continue;

    // Extract original question number if present for matching End-of-File Answer Key
    const origNumMatch = trimmed.match(/^(?:(?:Câu\s*hỏi|Câu|Question|Bài|Q)\s*(\d+)|(\d+)[:.)/>-])/i);
    const origNum = parseInt(origNumMatch?.[1] || origNumMatch?.[2] || String(questionCounter), 10);

    const { cleanedChunk, diagramUrl: assignedDiagram } = extractEmbeddedImgFromChunk(
      trimmed,
      diagramBlobs
    );

    const parsedQ = parseSingleQuestionChunk(
      cleanedChunk,
      questionCounter,
      courseCode || subjectHint,
      globalPassage,
      assignedDiagram
    );

    if (parsedQ) {
      // Attach end-of-file explanation
      const expKey = endExplanationKey.get(origNum) ?? endExplanationKey.get(questionCounter);
      if (!parsedQ.explanation && expKey) {
        parsedQ.explanation = expKey;
      }

      // Attach end-of-file answer key (A–F, single or multiple) if not already found inline
      if (!parsedQ.hasExplicitAnswer) {
        const tableAns = endAnswerKey.get(origNum) ?? endAnswerKey.get(questionCounter);
        if (tableAns && tableAns.length > 0) {
          const validAns = tableAns.filter((idx) => idx < parsedQ.options.length);
          if (validAns.length > 0) {
            parsedQ.correctAnswer = validAns;
            parsedQ.hasExplicitAnswer = true;
            if (validAns.length > 1) {
              parsedQ.type = 'multiple';
              parsedQ.expectedAnswerCount = parsedQ.expectedAnswerCount ?? validAns.length;
            }
          }
        }
      }

      // Validation warnings — NEVER silently fall back to [0] (option A)!
      if (parsedQ.type !== 'short_answer' && parsedQ.options.length < 2) {
        warnings.push({
          questionIndex: parsedQ.index,
          type: 'missing_options',
          message: `Câu ${parsedQ.index} chỉ có ${parsedQ.options.length} phương án lựa chọn.`,
        });
      }

      if (
        !parsedQ.hasExplicitAnswer ||
        (parsedQ.type !== 'short_answer' && parsedQ.correctAnswer.length === 0)
      ) {
        parsedQ.correctAnswer = [];
        warnings.push({
          questionIndex: parsedQ.index,
          type: 'missing_answer',
          message: `Câu ${parsedQ.index} chưa có đáp án đúng — cần chọn trong màn hình rà soát hoặc Nhập nhanh chuỗi đáp án.`,
        });
      }

      delete parsedQ.hasExplicitAnswer;
      questions.push(parsedQ);
      questionCounter++;
    }
  }

  return {
    examTitle: examTitle || 'Đề ôn tập FE',
    description: description || `Bộ đề gồm ${questions.length} câu hỏi chuẩn hóa cho ôn thi FE`,
    courseCode,
    durationMinutes: durationMinutes || 60,
    questions,
    warnings,
    rawText: clean,
  };
}

interface ParsedQuestionWithFlag extends Question {
  hasExplicitAnswer?: boolean;
}

/**
 * Parses an isolated question chunk into an OmniQuiz FE Question entity (2–6 options A–F, single/multi, code snippet).
 * Strictly sets correctAnswer = [] if no explicit answer is present.
 */
function parseSingleQuestionChunk(
  chunk: string,
  index: number,
  subjectHint?: string,
  globalPassage?: string,
  diagramUrl?: string
): ParsedQuestionWithFlag | null {
  const lines = chunk
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;

  let questionText = '';
  const options: string[] = [];
  let correctAnswers: number[] = [];
  let hasExplicitAnswer = false;
  let explanation = '';
  let questionType: QuestionType = 'single';
  let inOptions = false;
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
    let line = rawLine.trim();

    // Keep track of markdown code fences so lines inside ```...``` aren't misread as options/answers
    if (line.startsWith('```')) {
      inCodeFence = !inCodeFence;
      if (!inOptions) {
        questionText = questionText ? `${questionText}\n${rawLine}` : rawLine;
      } else if (options.length > 0) {
        options[options.length - 1] = `${options[options.length - 1]}\n${rawLine}`;
      }
      continue;
    }

    if (inCodeFence) {
      if (!inOptions) {
        questionText = questionText ? `${questionText}\n${rawLine}` : rawLine;
      } else if (options.length > 0) {
        options[options.length - 1] = `${options[options.length - 1]}\n${rawLine}`;
      }
      continue;
    }

    // Legacy Tag Format: Q:, T:, O:, A:, E:
    if (line.startsWith('Q:')) {
      questionText = line.substring(2).trim();
      continue;
    }
    if (line.startsWith('T:')) {
      const typeStr = line.substring(2).trim().toLowerCase();
      if (typeStr.includes('multi')) questionType = 'multiple';
      else if (typeStr.includes('true') || typeStr.includes('tf')) questionType = 'true_false';
      continue;
    }
    if (line.startsWith('O:')) {
      options.push(line.substring(2).trim());
      inOptions = true;
      continue;
    }
    if (line.startsWith('A:')) {
      const ansStr = line.substring(2).trim();
      const nums = ansStr
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !isNaN(n));
      if (nums.length > 0) {
        correctAnswers = nums;
        hasExplicitAnswer = true;
      } else {
        const letters = parseLetterAnswerIndices(ansStr);
        if (letters.length > 0) {
          correctAnswers = letters;
          hasExplicitAnswer = true;
        }
      }
      continue;
    }
    if (line.startsWith('E:')) {
      explanation = lines.slice(i).join('\n').replace(/^E:\s*/, '').trim();
      break;
    }

    // Inline Answer patterns supporting A–F & multi-select:
    // "Answer: A, C, E", "Đáp án: B, D", "=> A, C", "Key: F", "ANS: B", "Chọn A, D"
    const ansMatch = line.match(
      /^(?:(?:Đáp\s*án(?:\s*đúng)?|Answers?|Ans|Key|Correct(?:\s+answers?)?|Chọn)\s*[:=\-–>]+|=>\s*)\s*([A-Fa-f](?:[\s,/&+]*[A-Fa-f])*(?:\s*(?:and|và)\s*[A-Fa-f])*)\s*$/i
    );
    if (ansMatch?.[1]) {
      const parsed = parseLetterAnswerIndices(ansMatch[1]);
      if (parsed.length > 0) {
        correctAnswers = parsed;
        hasExplicitAnswer = true;
      }
      continue;
    }

    // Explanation patterns
    const expMatch = line.match(
      /^(?:Lời\s*giải|Explanation|Explain|HD|Hướng\s*dẫn|Giải\s*thích|Note)\s*[:\-]\s*([\s\S]*)/i
    );
    if (expMatch) {
      explanation = lines
        .slice(i)
        .join('\n')
        .replace(/^(?:Lời\s*giải|Explanation|Explain|HD|Hướng\s*dẫn|Giải\s*thích|Note)\s*[:\-]\s*/i, '')
        .trim();
      break;
    }

    // Option markers A–F (accepts A., A), (A), [A], a., a), *A., [CORRECT_OPT] A.)
    let isCorrectOption = false;
    if (line.startsWith('[CORRECT_OPT]')) {
      isCorrectOption = true;
      line = line.replace(/^\[CORRECT_OPT\]\s*/, '');
    } else if (/^\*\s*[\(\[]?[A-Fa-f][\)\]\.:\-]/i.test(line)) {
      isCorrectOption = true;
      line = line.replace(/^\*\s*/, '');
    }

    const optionMatch = line.match(/^(?:\(([A-Fa-f])\)|\[([A-Fa-f])\]|([A-Fa-f])[:.)])\s*(.*)/);
    if (optionMatch) {
      const matchedLetter = (optionMatch[1] || optionMatch[2] || optionMatch[3] || '').toUpperCase();
      const expectedIdx = LETTER_TO_INDEX[matchedLetter];

      // Guard against false-positive option match (e.g. a prose line starting with "A." inside stem before any A option, or letter jump > 1 unless starting at A)
      const isValidOptionProgression =
        (options.length === 0 && expectedIdx === 0) ||
        (options.length > 0 && expectedIdx !== undefined && expectedIdx === options.length && options.length < 6);

      if (isValidOptionProgression) {
        inOptions = true;
        let optText = (optionMatch[4] ?? '').trim();

        if (/\((?:đáp\s*án\s*đúng|đúng|correct)\)\s*$/i.test(optText)) {
          isCorrectOption = true;
          optText = optText.replace(/\((?:đáp\s*án\s*đúng|đúng|correct)\)\s*$/i, '').trim();
        } else if (/\s*(?:✓|✔|\*)\s*$/.test(optText)) {
          isCorrectOption = true;
          optText = optText.replace(/\s*(?:✓|✔|\*)\s*$/, '').trim();
        }

        const currentOptIdx = options.length;
        options.push(optText);

        if (isCorrectOption) {
          if (!correctAnswers.includes(currentOptIdx)) {
            correctAnswers.push(currentOptIdx);
          }
          hasExplicitAnswer = true;
        }
        continue;
      }
    }

    // Accumulate question stem or multiline option continuation
    if (!inOptions) {
      const cleanLine =
        !questionText
          ? rawLine
              .trim()
              .replace(
                /^(?:(?:Câu\s*hỏi|Câu|Question|Bài|Q)\s*\d+[:.\s/—–\)-]*|\d+(?:\([^)]*\))?[:.\s/—–\)>]\s*)/i,
                ''
              )
              .trim()
          : rawLine;
      if (cleanLine.trim()) {
        questionText = questionText ? `${questionText}\n${cleanLine}` : cleanLine;
      }
    } else if (options.length > 0) {
      const lastIdx = options.length - 1;
      options[lastIdx] = `${options[lastIdx]}\n${line}`;
    }
  }

  // Skip malformed chunks with no text and no options
  if (!questionText.trim() && options.length === 0) return null;

  // Validate answer indices within option bounds
  if (options.length > 0) {
    correctAnswers = Array.from(new Set(correctAnswers))
      .filter((idx) => idx >= 0 && idx < options.length)
      .sort((a, b) => a - b);
  }

  // Auto-detect programming code snippets in stem
  const { cleanedText, codeSnippet } = detectAndExtractCodeSnippet(questionText.trim());

  // Detect expectedAnswerCount from prompt text or multiple correct answers
  const promptExpected = detectExpectedAnswerCount(cleanedText);
  const expectedAnswerCount =
    promptExpected ?? (correctAnswers.length > 1 ? correctAnswers.length : undefined);

  if (correctAnswers.length > 1 || (expectedAnswerCount ?? 1) > 1) {
    questionType = 'multiple';
  } else if (options.length === 2 && /true|đúng/i.test(options[0] || '') && /false|sai/i.test(options[1] || '')) {
    questionType = 'true_false';
  } else {
    questionType = 'single';
  }

  return {
    id: `q_${index}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    index,
    text: cleanedText,
    type: questionType,
    options,
    correctAnswer: correctAnswers,
    expectedAnswerCount,
    hasExplicitAnswer: hasExplicitAnswer && correctAnswers.length > 0,
    explanation: explanation.trim() || undefined,
    passage: globalPassage,
    subject: subjectHint || 'FE',
    imageUrl: diagramUrl,
    codeSnippet,
    rawText: chunk.trim(),
  };
}

export interface DuplicateQuestionGroup {
  key: string;
  keepIndex: number; // 0-based index in input questions array
  memberIndices: number[]; // all 0-based indices belonging to this duplicate cluster
  duplicateIndices: number[]; // 0-based indices that would be removed
}

export interface DuplicateAnalysisResult {
  groups: DuplicateQuestionGroup[];
  duplicateIndices: Set<number>;
  keptDuplicateOriginals: Set<number>;
  duplicateCount: number;
}

export interface DeduplicateQuestionsResult {
  questions: Question[];
  removedCount: number;
  duplicateGroups: Array<{ kept: Question; removed: Question[] }>;
}

/**
 * Normalizes a question's stem (and embedded code snippet if separate) for smart duplicate detection:
 * - Strips leading question numbering ("Câu 12:", "Q45.", "Question 3)", "12.")
 * - Lowercases, removes extraneous punctuation, and collapses whitespace
 * - Preserves differentiation for generic prompts like "What is the output?" when code/options differ
 */
export function normalizeQuestionTextForDedup(
  input: string | Pick<Question, 'text' | 'codeSnippet' | 'options'>
): string {
  const rawText = typeof input === 'string' ? input : input.text || '';
  const codeSnippet = typeof input === 'string' ? undefined : input.codeSnippet?.code;
  const options = typeof input === 'string' ? undefined : input.options;

  const stripped = rawText
    .replace(/\uFEFF/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(
      /^\s*(?:(?:câu\s*hỏi|câu|question|bài|q)\s*\d+\s*[:.\-\/)>]*|\[\s*\d+\s*\]\s*|\d+\s*[:.\-\/)>]+)\s*/i,
      ''
    )
    .trim();

  // Preserve fenced code blocks & separate codeSnippet with operators intact so e.g.
  // "What is the output?" with `a + 1` vs `a - 1` or `x++` vs `x--` are NEVER conflated.
  const fencedParts: string[] = [];
  const stemWithoutFences = stripped.replace(/```[a-zA-Z0-9_+-]*[ \t]*\n([\s\S]*?)```/g, (_m, code: string) => {
    fencedParts.push(code.trim());
    return ' ';
  });

  const normalizedStem = stemWithoutFences
    .toLowerCase()
    .replace(/[.,;:?!'"`~…–—\-()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const codeParts = [...fencedParts];
  if (codeSnippet && codeSnippet.trim()) {
    const trimmedSnippet = codeSnippet.trim();
    if (!codeParts.some((c) => c === trimmedSnippet)) {
      codeParts.push(trimmedSnippet);
    }
  }

  const normalizedCode = codeParts
    .map((c) => c.toLowerCase().replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  const keyParts: string[] = [normalizedStem];
  if (normalizedCode) {
    keyParts.push(`code:${normalizedCode}`);
  }

  if (Array.isArray(options) && options.length > 0) {
    const optSig = options
      .map((o) =>
        String(o ?? '')
          .toLowerCase()
          .replace(/[.,;:?!'"`~…–—()[\]{}]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter(Boolean)
      .sort()
      .join('|');
    if (optSig) {
      keyParts.push(`opts:${optSig}`);
    }
  }

  return keyParts.filter(Boolean).join('::');
}

/**
 * Scores a Question's completeness so deduplication always keeps the richest copy:
 * prioritizes explicit correct answer > explanation > embedded image/code > more options > richer text.
 */
export function scoreQuestionCompleteness(q: Question): number {
  let score = 0;
  const hasAns =
    q.type === 'short_answer'
      ? Boolean(q.shortAnswerKey?.trim())
      : Array.isArray(q.correctAnswer) && q.correctAnswer.length > 0;
  if (hasAns) score += 100;
  if (q.explanation && q.explanation.trim().length > 0) score += 25;
  if (q.imageUrl || q.mediaUrl) score += 15;
  if (q.codeSnippet?.code || /```[\s\S]+```/.test(q.text)) score += 15;
  score += Math.min(q.options?.length || 0, 6) * 2;
  score += Math.min(Math.floor(((q.text?.length || 0) + (q.options?.join('').length || 0)) / 60), 10);
  return score;
}

/**
 * Identifies duplicate clusters across a question list without mutating the input array.
 */
export function findDuplicateQuestionGroups(questions: Question[]): DuplicateAnalysisResult {
  const buckets = new Map<string, number[]>();

  questions.forEach((q, idx) => {
    const key = normalizeQuestionTextForDedup(q);
    if (!key) return;
    const list = buckets.get(key);
    if (list) list.push(idx);
    else buckets.set(key, [idx]);
  });

  const groups: DuplicateQuestionGroup[] = [];
  const duplicateIndices = new Set<number>();
  const keptDuplicateOriginals = new Set<number>();

  for (const [key, memberIndices] of buckets.entries()) {
    if (memberIndices.length < 2) continue;

    // Pick best copy by completeness score (earliest wins on tie)
    let keepIndex = memberIndices[0]!;
    let bestScore = scoreQuestionCompleteness(questions[keepIndex]!);

    for (let i = 1; i < memberIndices.length; i++) {
      const candidateIdx = memberIndices[i]!;
      const candidateScore = scoreQuestionCompleteness(questions[candidateIdx]!);
      if (candidateScore > bestScore) {
        bestScore = candidateScore;
        keepIndex = candidateIdx;
      }
    }

    const dupList = memberIndices.filter((idx) => idx !== keepIndex);
    keptDuplicateOriginals.add(keepIndex);
    dupList.forEach((idx) => duplicateIndices.add(idx));

    groups.push({
      key,
      keepIndex,
      memberIndices,
      duplicateIndices: dupList,
    });
  }

  return {
    groups,
    duplicateIndices,
    keptDuplicateOriginals,
    duplicateCount: duplicateIndices.size,
  };
}

/**
 * Deduplicates a question array, keeping the most complete version of every duplicated question
 * (preferring explicit answer > explanation > media/code) and re-indexing 1..N cleanly.
 */
export function deduplicateQuestions(questions: Question[]): DeduplicateQuestionsResult {
  const analysis = findDuplicateQuestionGroups(questions);
  if (analysis.duplicateCount === 0) {
    return {
      questions: questions.map((q, idx) => ({ ...structuredClone(q), index: idx + 1 })),
      removedCount: 0,
      duplicateGroups: [],
    };
  }

  const keptQuestions: Question[] = [];
  questions.forEach((q, idx) => {
    if (!analysis.duplicateIndices.has(idx)) {
      keptQuestions.push({
        ...structuredClone(q),
        index: keptQuestions.length + 1,
      });
    }
  });

  const duplicateGroups = analysis.groups.map((g) => ({
    kept: structuredClone(questions[g.keepIndex]!),
    removed: g.duplicateIndices.map((idx) => structuredClone(questions[idx]!)),
  }));

  return {
    questions: keptQuestions,
    removedCount: analysis.duplicateCount,
    duplicateGroups,
  };
}
