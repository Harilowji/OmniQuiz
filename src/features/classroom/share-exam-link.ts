/**
 * src/features/classroom/share-exam-link.ts
 * Zero-Server Shareable Link & Instant QR Code Generator for OmniQuiz PRO
 * Enables instant 1-tap exam sharing without requiring cloud databases or file uploads.
 */

import { Exam } from '../../shared/types';
import { animeMascot } from '../mascot/anime-mascot';
import { soundEngine } from '../../shared/audio/sound-engine';
import { renderQrToCanvas } from '../../shared/components/qr-renderer';
import { escapeHtml } from '../../shared/security/sanitizer';

export interface CompactQuestionPayload {
  x: string; // text
  o: string[]; // options
  a: number[]; // correctAnswer
  e?: string; // explanation
  s?: string; // subject
}

export interface CompactExamPayload {
  t: string; // title
  d: number; // durationMinutes
  s: string; // subject
  q: CompactQuestionPayload[];
}

export class ShareExamLinkService {
  constructor() {}

  /**
   * Compresses an Exam object into a URL-safe Base64 string
   */
  public async encodeShareableExam(exam: Exam): Promise<string> {
    const compact: CompactExamPayload = {
      t: exam.title || 'Đề thi OmniQuiz',
      d: exam.durationMinutes || 15,
      s: exam.subject || 'Tổng hợp',
      q: (exam.questions || []).map((q) => ({
        x: q.text,
        o: q.options || [],
        a: q.correctAnswer || [0],
        e: q.explanation || '',
        s: q.subject || exam.subject,
      })),
    };

    const jsonStr = JSON.stringify(compact);

    try {
      // Use JSZip for high-ratio DEFLATE compression
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      zip.file('e.json', jsonStr);
      const compressedB64 = await zip.generateAsync({
        type: 'base64',
        compression: 'DEFLATE',
        compressionOptions: { level: 9 },
      });
      // Make URL-safe: replace +, /, =
      return encodeURIComponent(compressedB64);
    } catch {
      // Fallback: UTF-8 safe base64
      const utf8Safe = encodeURIComponent(jsonStr);
      return btoa(utf8Safe);
    }
  }

  /**
   * Decodes a compressed URL-safe string back into a full Exam object
   */
  public async decodeShareableExam(encoded: string): Promise<Exam | null> {
    if (!encoded || typeof encoded !== 'string') return null;

    try {
      const decodedRaw = decodeURIComponent(encoded.trim());

      // Attempt 1: Unzip via JSZip
      try {
        const { default: JSZip } = await import('jszip');
        const zip = await JSZip.loadAsync(decodedRaw, { base64: true });
        const file = zip.file('e.json');
        if (file) {
          const jsonStr = await file.async('string');
          const compact = JSON.parse(jsonStr) as CompactExamPayload;
          return this.unpackCompactExam(compact);
        }
      } catch {
        // Continue to fallback
      }

      // Attempt 2: Plain JSON or standard base64
      try {
        const jsonStr = decodeURIComponent(atob(decodedRaw));
        const compact = JSON.parse(jsonStr) as CompactExamPayload;
        return this.unpackCompactExam(compact);
      } catch {}

      // Attempt 3: Direct JSON string
      try {
        const compact = JSON.parse(decodedRaw) as CompactExamPayload;
        return this.unpackCompactExam(compact);
      } catch {}

      return null;
    } catch (e) {
      console.warn('[ShareExamLinkService] Failed to decode exam payload:', e);
      return null;
    }
  }

  private unpackCompactExam(compact: CompactExamPayload): Exam {
    const questions = (compact.q || []).map((q, idx) => ({
      id: `share_q_${Date.now()}_${idx + 1}`,
      index: idx + 1,
      text: q.x || `Câu hỏi ${idx + 1}`,
      type: 'single' as const,
      options: Array.isArray(q.o) && q.o.length > 0 ? q.o : ['A', 'B', 'C', 'D'],
      correctAnswer: Array.isArray(q.a) && q.a.length > 0 ? q.a : [0],
      explanation: q.e || '',
      subject: q.s || compact.s || 'Tổng hợp',
    }));

    return {
      id: `shared_exam_${Date.now()}`,
      title: compact.t || 'Đề thi được chia sẻ',
      description: `Đề thi chia sẻ gồm ${questions.length} câu hỏi.`,
      durationMinutes: compact.d || 15,
      totalQuestions: questions.length,
      subject: compact.s || 'Tổng hợp',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions,
    };
  }

  /**
   * Generates full share URL
   */
  public async generateShareUrl(exam: Exam): Promise<string> {
    const compressed = await this.encodeShareableExam(exam);
    const baseUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}${window.location.pathname}`
        : 'https://omni-quiz-harilowji.vercel.app/';

    // If payload is very long, use hash #share= to avoid server query string limit
    const separator = compressed.length > 1800 ? '#share=' : '?share=';
    return `${baseUrl}${separator}${compressed}`;
  }

  /**
   * Real ISO/IEC 18004 QR Code Generator powered by `qrcode`
   */
  public renderQrCode(canvas: HTMLCanvasElement, text: string, size: number = 240): void {
    void renderQrToCanvas(canvas, text, size);
  }

  /**
   * Opens the Share Exam Modal with Live QR and 1-tap Copy
   */
  public async openShareModal(exam: Exam): Promise<void> {
    let modal = document.getElementById('share-exam-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'share-exam-modal';
      modal.className = 'modal-overlay';
      modal.style.zIndex = '99996';
      document.body.appendChild(modal);
    }

    const roomCode = (exam.roomCode || exam.id || '000000').toString().trim();
    const origin = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : 'https://omniquiz.app/';
    const officialUrl = `${origin}?room=${encodeURIComponent(roomCode)}`;

    modal.innerHTML = `
      <div class="modal-content share-modal-card">
        <div class="share-modal-header">
          <div class="share-modal-title-group">
            <span class="share-modal-icon">🔗</span>
            <div>
              <h2 class="share-modal-title">Chia Sẻ Đề Thi 1-Chạm</h2>
              <p class="share-modal-subtitle">Chọn chế độ Phòng thi bảo mật (Azota) hoặc Tự luyện nhanh offline</p>
            </div>
          </div>
          <button type="button" class="btn-action btn-del" id="btn-close-share-modal">✕</button>
        </div>

        <div class="share-modal-body">
          <div class="share-exam-badge">
            <span class="badge-icon">📝</span>
            <div class="badge-info">
              <strong>${escapeHtml(exam.title)}</strong>
              <small>${exam.questions.length} câu hỏi • ${exam.durationMinutes} phút • ${escapeHtml(exam.subject)}</small>
            </div>
          </div>

          <div style="display: flex; gap: 8px; margin: 12px 0;">
            <button type="button" class="btn-action btn-primary" id="tab-share-official" style="flex: 1; justify-content: center;">
              🛡️ Phòng Thi Bảo Mật (Azota)
            </button>
            <button type="button" class="btn-action" id="tab-share-offline" style="flex: 1; justify-content: center;">
              ⚡ Tự Luyện Nhanh (Offline)
            </button>
          </div>

          <div id="share-mode-banner" style="background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.35); color: #34d399; border-radius: 10px; padding: 8px 12px; font-size: 0.82rem; margin-bottom: 12px;">
            🛡️ <strong>Phòng Thi Bảo Mật:</strong> Link KHÔNG chứa đáp án đúng. Học sinh thi theo đồng hồ Server và chấm điểm bảo mật trên Supabase.
          </div>

          <div class="share-qr-preview-box">
            <canvas id="share-qr-canvas" width="220" height="220"></canvas>
            <div class="share-qr-instructions">
              <p>📱 Quét bằng Camera điện thoại hoặc app Zalo để mở phòng thi trực tiếp.</p>
              <button type="button" class="btn-action btn-download-qr" id="btn-download-qr">
                💾 Tải mã QR về máy
              </button>
            </div>
          </div>

          <div class="share-url-container">
            <label for="input-share-url">Link chia sẻ:</label>
            <div class="share-input-row">
              <input type="text" id="input-share-url" class="custom-select share-link-input" readonly value="${escapeHtml(officialUrl)}">
              <button type="button" class="btn-action btn-primary" id="btn-copy-share-url">
                📋 Sao chép
              </button>
            </div>
          </div>
        </div>

        <div class="share-modal-footer">
          <button type="button" class="btn-action" id="btn-done-share">Đóng</button>
        </div>
      </div>
    `;

    modal.style.display = 'flex';

    const closeModal = () => {
      if (modal) modal.style.display = 'none';
    };

    modal.querySelector('#btn-close-share-modal')?.addEventListener('click', closeModal);
    modal.querySelector('#btn-done-share')?.addEventListener('click', closeModal);

    const canvas = modal.querySelector('#share-qr-canvas') as HTMLCanvasElement;
    const urlInput = modal.querySelector('#input-share-url') as HTMLInputElement;
    const copyBtn = modal.querySelector('#btn-copy-share-url') as HTMLButtonElement;
    const downloadBtn = modal.querySelector('#btn-download-qr') as HTMLButtonElement;
    const tabOfficial = modal.querySelector('#tab-share-official') as HTMLButtonElement | null;
    const tabOffline = modal.querySelector('#tab-share-offline') as HTMLButtonElement | null;
    const banner = modal.querySelector('#share-mode-banner') as HTMLElement | null;

    let activeUrl = officialUrl;
    let offlineUrlCache: string | null = null;

    const applyActiveUrl = (url: string) => {
      activeUrl = url;
      if (urlInput) urlInput.value = url;
      if (canvas) this.renderQrCode(canvas, url, 220);
    };

    applyActiveUrl(officialUrl);

    tabOfficial?.addEventListener('click', () => {
      tabOfficial.classList.add('btn-primary');
      tabOffline?.classList.remove('btn-primary');
      if (banner) {
        banner.style.background = 'rgba(16, 185, 129, 0.12)';
        banner.style.borderColor = 'rgba(16, 185, 129, 0.35)';
        banner.style.color = '#34d399';
        banner.innerHTML = '🛡️ <strong>Phòng Thi Bảo Mật:</strong> Link KHÔNG chứa đáp án đúng. Học sinh thi theo đồng hồ Server và chấm điểm bảo mật trên Supabase.';
      }
      applyActiveUrl(officialUrl);
    });

    tabOffline?.addEventListener('click', async () => {
      tabOffline.classList.add('btn-primary');
      tabOfficial?.classList.remove('btn-primary');
      if (banner) {
        banner.style.background = 'rgba(245, 158, 11, 0.14)';
        banner.style.borderColor = 'rgba(245, 158, 11, 0.45)';
        banner.style.color = '#fbbf24';
        banner.innerHTML = '⚠️ <strong>Cảnh báo Tự Luyện Offline:</strong> Link tự chứa toàn bộ dữ liệu và đáp án để chấm không cần mạng. KHÔNG dùng cho bài kiểm tra chính thức!';
      }
      if (!offlineUrlCache) {
        if (urlInput) urlInput.value = 'Đang tạo link nén offline...';
        offlineUrlCache = await this.generateShareUrl(exam);
      }
      applyActiveUrl(offlineUrlCache);
    });

    copyBtn?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(activeUrl);
        copyBtn.textContent = '✅ Đã chép!';
        soundEngine.playClick();
        animeMascot.speak('📋 Đã sao chép Link đề thi! Gửi cho bạn bè ngay nhé! ✨', 3500, 'happy');
        setTimeout(() => {
          copyBtn.textContent = '📋 Sao chép';
        }, 2000);
      } catch {
        urlInput.select();
        document.execCommand('copy');
        copyBtn.textContent = '✅ Đã chép!';
      }
    });

    downloadBtn?.addEventListener('click', () => {
      if (!canvas) return;
      const dataUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `OmniQuiz_QR_${exam.title.replace(/[^a-zA-Z0-9]/g, '_')}.png`;
      a.click();
      soundEngine.playClick();
    });
  }
}

export const shareExamLinkService = new ShareExamLinkService();
