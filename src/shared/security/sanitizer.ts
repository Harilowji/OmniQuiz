/**
 * src/shared/security/sanitizer.ts
 * Enterprise HTML Sanitizer using DOMPurify
 * Defends against Stored DOM XSS (SEC-01) across exam, practice, and flashcard views.
 */
import DOMPurify, { type Config } from 'dompurify';

const SANITIZE_CONFIG: Config = {
  ALLOWED_TAGS: [
    'p', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'br', 'hr',
    'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'img', 'div', 'button', 'input', 'label', 'mark', 'blockquote', 'kbd', 'small', 'del', 'ins',
    // KaTeX / MathML support
    'math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'annotation',
    'mstyle', 'mfrac', 'msup', 'msub', 'msubsup', 'msqrt', 'mroot',
    'mspace', 'mtext', 'mtable', 'mtr', 'mtd',
    // SVG icons / diagram shapes
    'svg', 'path', 'g', 'circle', 'rect', 'line', 'polygon', 'polyline'
  ],
  ALLOWED_ATTR: [
    'class', 'id', 'src', 'alt', 'width', 'height', 'style', 'title', 'loading', 'checked',
    'aria-hidden', 'aria-pressed', 'aria-selected', 'aria-checked', 'aria-label', 'role', 'tabindex', 'href', 'target', 'rel',
    'type', 'disabled', 'for', 'value', 'placeholder', 'autocomplete',
    'data-q', 'data-opt', 'data-rate', 'data-sub', 'data-val', 'data-tab',
    'data-review-tab', 'data-check-q', 'data-flag-q', 'data-code', 'data-lang',
    // SVG & MathML attributes (preserveAspectRatio is required by KaTeX \sqrt and extensible arrows)
    'viewBox', 'xmlns', 'preserveAspectRatio', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
    'stroke-linejoin', 'd', 'cx', 'cy', 'r', 'x', 'y',
    'encoding', 'mathvariant', 'stretchy', 'fence', 'separator', 'accent', 'lspace', 'rspace', 'minsize', 'maxsize'
  ],
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base', 'link', 'meta', 'applet'],
  FORBID_ATTR: [
    'onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur',
    'onmouseenter', 'onmouseleave', 'onkeydown', 'onkeyup', 'data-action'
  ],
};

type PurifierType = { sanitize: (dirty: string, config?: Config) => string };

function initPurifier(): PurifierType {
  // If window is defined globally in browser environment
  if (typeof window !== 'undefined') {
    if (typeof (DOMPurify as unknown as PurifierType).sanitize === 'function') {
      return DOMPurify as unknown as PurifierType;
    }
    return DOMPurify(window as unknown as Window & typeof globalThis) as unknown as PurifierType;
  }

  // Node.js test environment: load jsdom dynamically without bundling it into browser assets
  try {
    if (typeof process !== 'undefined' && process.versions?.node) {
      const dynamicRequire = Function('return require')() as (id: string) => { JSDOM: new (html: string) => { window: unknown } };
      const { JSDOM } = dynamicRequire('jsdom');
      const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
      return DOMPurify(dom.window as unknown as Window & typeof globalThis) as unknown as PurifierType;
    }
  } catch {}
  return {
    sanitize: (dirty: string): string => {
      return dirty
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
        .replace(/on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/javascript\s*:[^"'\s>]+/gi, '');
    },
  };
}

let purifierInstance: PurifierType | null = null;

/**
 * Sanitizes an untrusted HTML string using DOMPurify with EdTech whitelist.
 * Strips malicious script tags, iframe, inline event handlers (onerror, onclick), etc.
 */
export function sanitizeHtml(dirtyHtml: string): string {
  if (!dirtyHtml) return '';
  if (!purifierInstance) {
    purifierInstance = initPurifier();
  }
  return purifierInstance.sanitize(dirtyHtml, SANITIZE_CONFIG);
}

/**
 * Escapes untrusted plain text for safe interpolation into HTML templates.
 */
export function escapeHtml(raw: string | undefined | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates image/media URLs to block javascript:, vbscript:, and non-image data: URIs.
 */
export function sanitizeSafeUrl(raw: string | undefined | null): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^blob:/i.test(trimmed)) return trimmed;
  if (/^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,/i.test(trimmed)) return trimmed;
  // Allow relative local asset paths, but block protocol-relative //evil.com
  if (/^(?:\/(?!\/)|assets\/|\.\/)/i.test(trimmed)) return trimmed;
  return '';
}

/**
 * Neutralizes CSV/Excel formula injection (CWE-1236) by prefixing cells that
 * begin with spreadsheet formula triggers (=, +, -, @, tab, CR) with a leading
 * apostrophe, while preserving plain negative numbers (e.g. -4, -12.5) and '--'.
 */
export function sanitizeCsvCell(raw: string | number | undefined | null): string {
  if (raw === undefined || raw === null) return '';
  const str = String(raw);
  if (!str) return '';
  if (str === '--' || /^-\d+(?:\.\d+)?$/.test(str)) {
    return str;
  }
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}
