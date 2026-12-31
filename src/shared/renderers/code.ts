/**
 * src/shared/renderers/code.ts - Zero-Dependency IDE Syntax Highlighter & Code Renderer
 * Supports C/C++, Java, SQL, Python, JavaScript/TypeScript with WCAG AA+ token classes.
 * 100% XSS-safe: every token value is HTML-escaped before wrapping in span tags.
 */

export type SyntaxTokenType =
  | 'plain'
  | 'keyword'
  | 'type'
  | 'string'
  | 'number'
  | 'comment'
  | 'preprocessor'
  | 'sql-clause';

export interface SyntaxToken {
  type: SyntaxTokenType;
  text: string;
}

type NormalizedLanguage = 'c' | 'java' | 'sql' | 'python' | 'js' | 'plain';

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'const', 'continue', 'default', 'do', 'else', 'enum', 'extern',
  'for', 'goto', 'if', 'inline', 'register', 'restrict', 'return', 'sizeof', 'static',
  'struct', 'switch', 'typedef', 'union', 'volatile', 'while', 'class', 'namespace',
  'using', 'public', 'private', 'protected', 'virtual', 'override', 'new', 'delete',
  'try', 'catch', 'throw', 'template', 'typename', 'nullptr', 'true', 'false', 'this',
]);

const C_TYPES = new Set([
  'void', 'char', 'short', 'int', 'long', 'float', 'double', 'signed', 'unsigned', 'bool',
  'size_t', 'ssize_t', 'ptrdiff_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t',
  'uint16_t', 'uint32_t', 'uint64_t', 'FILE', 'NULL', 'string', 'vector', 'map', 'set',
]);

const JAVA_KEYWORDS = new Set([
  'abstract', 'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
  'do', 'else', 'enum', 'extends', 'final', 'finally', 'for', 'if', 'implements', 'import',
  'instanceof', 'interface', 'native', 'new', 'package', 'private', 'protected', 'public',
  'return', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw',
  'throws', 'transient', 'try', 'volatile', 'while', 'true', 'false', 'null', 'var', 'record',
]);

const JAVA_TYPES = new Set([
  'boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'void',
  'String', 'Object', 'Integer', 'Double', 'Boolean', 'Character', 'Long', 'Float',
  'List', 'ArrayList', 'LinkedList', 'Map', 'HashMap', 'Set', 'HashSet', 'Queue',
  'Stack', 'Scanner', 'System', 'Math', 'Exception', 'RuntimeException', 'Arrays',
]);

const PYTHON_KEYWORDS = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
  'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
  'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'True', 'try', 'while', 'with', 'yield', 'match', 'case',
]);

const PYTHON_TYPES = new Set([
  'int', 'float', 'str', 'bool', 'list', 'dict', 'set', 'tuple', 'bytes', 'object',
  'range', 'len', 'print', 'input', 'type', 'isinstance', 'enumerate', 'zip', 'map', 'filter',
  'Exception', 'ValueError', 'TypeError', 'KeyError', 'IndexError',
]);

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
  'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'let', 'new', 'null', 'of', 'private', 'protected', 'public', 'readonly', 'return',
  'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined',
  'var', 'void', 'while', 'with', 'yield', 'as', 'keyof', 'satisfies',
]);

const JS_TYPES = new Set([
  'string', 'number', 'boolean', 'any', 'unknown', 'never', 'object', 'symbol', 'bigint',
  'Array', 'Object', 'String', 'Number', 'Boolean', 'Promise', 'Map', 'Set', 'Date',
  'RegExp', 'Error', 'Record', 'Partial', 'Required', 'Readonly', 'Pick', 'Omit', 'console', 'Math', 'JSON',
]);

const SQL_CLAUSES = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'HAVING', 'ORDER', 'JOIN', 'INNER', 'LEFT',
  'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON', 'AS', 'INSERT', 'INTO', 'VALUES', 'UPDATE',
  'SET', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'TABLE', 'VIEW', 'INDEX', 'DATABASE',
  'PRIMARY', 'FOREIGN', 'KEY', 'REFERENCES', 'CONSTRAINT', 'UNIQUE', 'CHECK', 'DEFAULT',
  'DISTINCT', 'TOP', 'LIMIT', 'OFFSET', 'UNION', 'INTERSECT', 'EXCEPT', 'ALL', 'AND',
  'OR', 'NOT', 'IN', 'BETWEEN', 'LIKE', 'IS', 'NULL', 'EXISTS', 'CASE', 'WHEN', 'THEN',
  'ELSE', 'END', 'ASC', 'DESC', 'WITH', 'OVER', 'PARTITION', 'BEGIN', 'COMMIT', 'ROLLBACK',
  'EXEC', 'EXECUTE', 'PROCEDURE', 'TRIGGER', 'FUNCTION', 'RETURNS', 'DECLARE', 'TRUNCATE',
]);

const SQL_TYPES_AND_FUNCS = new Set([
  'INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'REAL',
  'BIT', 'CHAR', 'VARCHAR', 'NCHAR', 'NVARCHAR', 'TEXT', 'DATE', 'DATETIME', 'DATETIME2',
  'TIME', 'TIMESTAMP', 'BOOLEAN', 'MONEY', 'BINARY', 'VARBINARY',
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'ISNULL', 'CAST', 'CONVERT',
  'LEN', 'LENGTH', 'SUBSTRING', 'UPPER', 'LOWER', 'TRIM', 'GETDATE', 'NOW', 'YEAR', 'MONTH', 'DAY',
]);

function normalizeLanguage(language: string): NormalizedLanguage {
  const l = (language || '').trim().toLowerCase();
  if (l === 'c' || l === 'cpp' || l === 'c++' || l === 'cc' || l === 'cxx' || l === 'h' || l === 'hpp') {
    return 'c';
  }
  if (l === 'java') return 'java';
  if (l === 'sql' || l === 'tsql' || l === 'mysql' || l === 'pgsql' || l === 'postgres' || l === 'plsql') {
    return 'sql';
  }
  if (l === 'py' || l === 'python' || l === 'python3') return 'python';
  if (l === 'js' || l === 'javascript' || l === 'ts' || l === 'typescript' || l === 'jsx' || l === 'tsx') {
    return 'js';
  }
  return 'plain';
}

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

export class CodeRenderer {
  static escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  /**
   * Tokenize source code safely into semantic tokens (zero external dependencies).
   */
  static tokenize(code: string, language: string = 'plaintext'): SyntaxToken[] {
    const lang = normalizeLanguage(language);
    if (!code) return [];
    if (lang === 'plain') {
      return [{ type: 'plain', text: code }];
    }

    const tokens: SyntaxToken[] = [];
    const len = code.length;
    let i = 0;

    const pushToken = (type: SyntaxTokenType, text: string) => {
      if (!text) return;
      const last = tokens[tokens.length - 1];
      if (last && last.type === type) {
        last.text += text;
      } else {
        tokens.push({ type, text });
      }
    };

    const atLineStart = (pos: number): boolean => {
      let k = pos - 1;
      while (k >= 0 && (code[k] === ' ' || code[k] === '\t')) k--;
      return k < 0 || code[k] === '\n';
    };

    while (i < len) {
      const ch = code[i]!;
      const next = i + 1 < len ? code[i + 1]! : '';

      // 1. C/C++ Preprocessor directives (#include <stdio.h>, #define MAX 100)
      if (lang === 'c' && ch === '#' && atLineStart(i)) {
        const start = i;
        while (i < len && code[i] !== '\n') {
          // Stop before inline // or /* comment on preprocessor line
          if (code[i] === '/' && (code[i + 1] === '/' || code[i + 1] === '*')) break;
          i++;
        }
        const directive = code.slice(start, i);
        // Split "#include" + header string cleanly when present
        const incMatch = directive.match(/^(\s*#\s*[a-zA-Z_]\w*)(\s+)(<[^>\n]+>|"[^"\n]+")(.*)$/);
        if (incMatch) {
          pushToken('preprocessor', incMatch[1]!);
          pushToken('plain', incMatch[2]!);
          pushToken('string', incMatch[3]!);
          if (incMatch[4]) pushToken('plain', incMatch[4]);
        } else {
          const dirMatch = directive.match(/^(\s*#\s*[a-zA-Z_]\w*)(.*)$/);
          if (dirMatch) {
            pushToken('preprocessor', dirMatch[1]!);
            if (dirMatch[2]) {
              // Tokenize remainder (e.g. #define PI 3.14)
              const sub = this.tokenize(dirMatch[2], 'c');
              for (const t of sub) pushToken(t.type, t.text);
            }
          } else {
            pushToken('preprocessor', directive);
          }
        }
        continue;
      }

      // 2. Single-line comments
      if (
        (lang === 'python' && ch === '#') ||
        (lang === 'sql' && ch === '-' && next === '-') ||
        ((lang === 'c' || lang === 'java' || lang === 'js') && ch === '/' && next === '/')
      ) {
        const start = i;
        while (i < len && code[i] !== '\n') i++;
        pushToken('comment', code.slice(start, i));
        continue;
      }

      // 3. Multi-line block comments /* ... */ (C, Java, JS, SQL)
      if ((lang === 'c' || lang === 'java' || lang === 'js' || lang === 'sql') && ch === '/' && next === '*') {
        const start = i;
        i += 2;
        while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i++;
        if (i < len) i += 2;
        pushToken('comment', code.slice(start, i));
        continue;
      }

      // 4. Python triple-quoted strings
      if (
        lang === 'python' &&
        (ch === '"' || ch === "'") &&
        code[i + 1] === ch &&
        code[i + 2] === ch
      ) {
        const quote = ch;
        const start = i;
        i += 3;
        while (i < len) {
          if (code[i] === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (code[i] === quote && code[i + 1] === quote && code[i + 2] === quote) {
            i += 3;
            break;
          }
          i++;
        }
        pushToken('string', code.slice(start, i));
        continue;
      }

      // 5. Quoted strings & char literals ("...", '...', JS `...`)
      if (ch === '"' || ch === "'" || (lang === 'js' && ch === '`')) {
        const quote = ch;
        const start = i;
        i++;
        while (i < len) {
          const cur = code[i]!;
          if (cur === '\\' && quote !== "'" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (cur === '\\' && lang !== 'sql' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (lang === 'sql' && cur === quote && code[i + 1] === quote) {
            i += 2;
            continue;
          }
          if (cur === quote) {
            i++;
            break;
          }
          if (cur === '\n' && quote !== '`') break;
          i++;
        }
        pushToken('string', code.slice(start, i));
        continue;
      }

      // 6. Numbers (hex 0x..., binary 0b..., float, integer)
      if (isDigit(ch) || (ch === '.' && isDigit(next))) {
        const start = i;
        if (ch === '0' && (next === 'x' || next === 'X' || next === 'b' || next === 'B')) {
          i += 2;
          while (i < len && /[0-9a-fA-F_]/.test(code[i]!)) i++;
        } else {
          while (i < len && /[0-9_]/.test(code[i]!)) i++;
          if (i < len && code[i] === '.' && i + 1 < len && isDigit(code[i + 1]!)) {
            i++;
            while (i < len && /[0-9_]/.test(code[i]!)) i++;
          }
          if (i < len && (code[i] === 'e' || code[i] === 'E')) {
            const expStart = i;
            i++;
            if (i < len && (code[i] === '+' || code[i] === '-')) i++;
            if (i < len && isDigit(code[i]!)) {
              while (i < len && /[0-9_]/.test(code[i]!)) i++;
            } else {
              i = expStart;
            }
          }
          while (i < len && /[fFlLuU]/.test(code[i]!)) i++;
        }
        pushToken('number', code.slice(start, i));
        continue;
      }

      // 7. Java annotations / Python decorators (@Override, @staticmethod)
      if ((lang === 'java' || lang === 'python') && ch === '@' && isIdentStart(next)) {
        const start = i;
        i++;
        while (i < len && isIdentPart(code[i]!)) i++;
        pushToken('preprocessor', code.slice(start, i));
        continue;
      }

      // 8. Identifiers -> classify as keyword / type / sql-clause / plain
      if (isIdentStart(ch)) {
        const start = i;
        i++;
        while (i < len && isIdentPart(code[i]!)) i++;
        const word = code.slice(start, i);

        let tokenType: SyntaxTokenType = 'plain';
        if (lang === 'c') {
          if (C_KEYWORDS.has(word)) tokenType = 'keyword';
          else if (C_TYPES.has(word)) tokenType = 'type';
        } else if (lang === 'java') {
          if (JAVA_KEYWORDS.has(word)) tokenType = 'keyword';
          else if (JAVA_TYPES.has(word)) tokenType = 'type';
        } else if (lang === 'python') {
          if (PYTHON_KEYWORDS.has(word)) tokenType = 'keyword';
          else if (PYTHON_TYPES.has(word)) tokenType = 'type';
        } else if (lang === 'js') {
          if (JS_KEYWORDS.has(word)) tokenType = 'keyword';
          else if (JS_TYPES.has(word)) tokenType = 'type';
        } else if (lang === 'sql') {
          const upper = word.toUpperCase();
          if (SQL_CLAUSES.has(upper)) tokenType = 'sql-clause';
          else if (SQL_TYPES_AND_FUNCS.has(upper)) tokenType = 'type';
        }

        pushToken(tokenType, word);
        continue;
      }

      // 9. Plain character (operators, punctuation, whitespace, newlines)
      pushToken('plain', ch);
      i++;
    }

    return tokens;
  }

  /**
   * Splits a token stream into per-line highlighted HTML strings (every text segment strictly escaped).
   */
  static highlightLines(code: string, language: string = 'plaintext'): string[] {
    const normalized = code.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const tokens = this.tokenize(normalized, language);
    const lines: string[] = [''];

    for (const token of tokens) {
      const parts = token.text.split('\n');
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) lines.push('');
        const segment = parts[p]!;
        if (!segment) continue;
        const safe = this.escapeHtml(segment);
        if (token.type === 'plain') {
          lines[lines.length - 1] += safe;
        } else {
          lines[lines.length - 1] += `<span class="tok-${token.type}">${safe}</span>`;
        }
      }
    }

    return lines;
  }

  /**
   * Convenience helper returning full highlighted HTML string (with \n line breaks).
   */
  static highlightCode(code: string, language: string = 'plaintext'): string {
    return this.highlightLines(code, language).join('\n');
  }

  /**
   * Render formatted code block (compact single-line HTML so parent pre-wrap never injects blank lines)
   */
  static renderCodeBlock(code: string, language: string = 'plaintext'): string {
    const cleanCode = code.trim();
    const highlightedLines = this.highlightLines(cleanCode, language);
    const numberedLines = highlightedLines
      .map((lineHtml, idx) => {
        const lineNum = idx + 1;
        return `<span class="code-line"><span class="code-line-number">${lineNum}</span><span class="code-line-content">${lineHtml}</span></span>`;
      })
      .join('');

    const rawLang = (language || 'code').trim().toLowerCase().replace(/[^a-z0-9_+-]/g, '') || 'code';
    const safeLang = this.escapeHtml(rawLang);

    return `<div class="quiz-code-block-wrap" data-lang="${safeLang}"><div class="quiz-code-header"><span class="code-lang-tag">${safeLang.toUpperCase()}</span><button type="button" class="btn-copy-code" data-code="${encodeURIComponent(cleanCode)}"><span class="copy-label">Sao chép</span></button></div><pre class="quiz-code-block"><code>${numberedLines}</code></pre></div>`;
  }

  /**
   * Convert inline markdown backticks (`code`) to XSS-safe <code class="inline-code">...</code>
   * using a single-pass left-to-right matcher so:
   * - KaTeX $$...$$ and $...$ appearing before backticks are left untouched
   * - Literal '$' inside `code` (e.g. `$HOME` and `$PATH`) is escaped to &#36; and never misread as math
   */
  static renderInlineCode(content: string): string {
    if (!content || !content.includes('`')) return content;

    // Match in left-to-right order:
    // 1) Display math $$...$$ (preserve as-is)
    // 2) Inline code `...` (single backtick pair, single-line, non-empty)
    // 3) Inline math $...$ (preserve as-is)
    const pattern = /\$\$[\s\S]+?\$\$|(?<!`)`([^`\n]+?)`(?!`)|(?<!\$)\$(?!\$)([^\n$]+?)\$(?!\$)/g;
    return content.replace(pattern, (fullMatch: string, inlineCodeInner?: string) => {
      if (inlineCodeInner !== undefined) {
        const escaped = this.escapeHtml(inlineCodeInner).replace(/\$/g, '&#36;');
        return `<code class="inline-code">${escaped}</code>`;
      }
      return fullMatch;
    });
  }

  /**
   * Scan markdown-style ```lang ... ``` blocks AND inline `code` backticks in question/option/explanation texts.
   * Fenced blocks are extracted first so backticks inside fenced JS/TS/SQL snippets are never touched.
   */
  static parseMarkdownCodeBlocks(content: string): string {
    if (!content) return '';

    const fencedBlocks: string[] = [];
    const withPlaceholders = content.replace(/```([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = fencedBlocks.push(this.renderCodeBlock(code, lang || 'text')) - 1;
      return `\u0000FENCED_${idx}\u0000`;
    });

    const withInline = this.renderInlineCode(withPlaceholders);

    return withInline.replace(/\u0000FENCED_(\d+)\u0000/g, (_m, idxStr: string) => {
      return fencedBlocks[Number(idxStr)] ?? '';
    });
  }
}
