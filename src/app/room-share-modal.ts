import { themeManager } from '../features/theme/theme-manager';
import { escapeHtml } from '../shared/security/sanitizer';

export function showRoomShareModal(pin: string, examTitle: string): void {
  let modal = document.getElementById('room-share-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'room-share-modal';
    modal.style.cssText = `
      position: fixed; inset: 0; z-index: 9996; background: rgba(9, 13, 22, 0.85);
      backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 16px;
    `;
    document.body.appendChild(modal);
  }

  const safePin = escapeHtml(pin);
  const safeTitle = escapeHtml(examTitle);
  const shareUrl = `${window.location.origin}${window.location.pathname}?pin=${encodeURIComponent(pin)}`;

  modal.innerHTML = `
    <div style="
      background: #0f172a; border: 1px solid rgba(0, 240, 255, 0.4); border-radius: 20px;
      width: 95%; max-width: 480px; text-align: center; padding: 24px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.8);
    ">
      <h3 style="margin: 0 0 6px; color: #f8fafc; font-size: 1.25rem;">🎉 Đã Tạo Phòng Thi Trực Tuyến</h3>
      <p style="margin: 0 0 16px; color: #94a3b8; font-size: 0.88rem;">${safeTitle}</p>

      <div style="background: rgba(0, 240, 255, 0.1); border: 2px dashed #00f0ff; border-radius: 12px; padding: 12px; margin-bottom: 16px;">
        <span style="font-size: 0.8rem; color: #94a3b8; text-transform: uppercase; letter-spacing: 1px; display: block;">Mã PIN vào phòng</span>
        <strong style="font-size: 2.4rem; color: #00f0ff; letter-spacing: 6px; font-family: monospace;">${safePin}</strong>
      </div>

      <div style="display: flex; justify-content: center; margin-bottom: 16px;">
        <canvas id="share-modal-qr-canvas" width="200" height="200" style="border-radius: 12px; box-shadow: 0 4px 14px rgba(0,0,0,0.4);"></canvas>
      </div>

      <div style="display: flex; flex-direction: column; gap: 8px;">
        <button type="button" id="btn-copy-share-link" style="
          background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); color: #f8fafc;
          padding: 10px; border-radius: 10px; cursor: pointer; font-size: 0.88rem; font-weight: 600;
        ">📋 Sao chép đường link phòng thi</button>

        <button type="button" id="btn-open-live-proctor" style="
          background: linear-gradient(135deg, #00f0ff, #0284c7); border: none; color: #090d16;
          padding: 11px; border-radius: 10px; cursor: pointer; font-size: 0.92rem; font-weight: 700;
        ">📡 Mở Bảng Giám Sát Phòng Thi (Live)</button>

        <button type="button" id="btn-close-room-share" style="
          background: transparent; border: none; color: #94a3b8; padding: 8px; cursor: pointer; font-size: 0.85rem;
        ">✕ Đóng cửa sổ</button>
      </div>
    </div>
  `;

  modal.style.display = 'flex';

  const qrCanvas = modal.querySelector('#share-modal-qr-canvas') as HTMLCanvasElement | null;
  if (qrCanvas) {
    void import('../features/classroom/classroom-manager').then(({ classroomManager }) => {
      classroomManager.renderQrToCanvas(qrCanvas, shareUrl, 200);
    });
  }

  modal.querySelector('#btn-copy-share-link')?.addEventListener('click', () => {
    void navigator.clipboard.writeText(shareUrl);
    themeManager.showToast('✅ Đã sao chép link phòng thi vào bộ nhớ tạm!');
  });

  modal.querySelector('#btn-open-live-proctor')?.addEventListener('click', () => {
    modal!.style.display = 'none';
    void import('../features/classroom/classroom-manager').then(({ classroomManager }) => {
      classroomManager.showTeacherDashboardModal(pin);
    });
  });

  modal.querySelector('#btn-close-room-share')?.addEventListener('click', () => {
    modal!.style.display = 'none';
  });
}
