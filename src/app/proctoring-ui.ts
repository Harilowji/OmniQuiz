export function showProctoringBanner(msg: string): void {
  let banner = document.getElementById('proctoring-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'proctoring-banner';
    banner.style.position = 'fixed';
    banner.style.top = '0';
    banner.style.left = '0';
    banner.style.right = '0';
    banner.style.background = '#ef4444';
    banner.style.color = '#fff';
    banner.style.padding = '10px';
    banner.style.textAlign = 'center';
    banner.style.fontWeight = 'bold';
    banner.style.zIndex = '50';
    document.body.appendChild(banner);
  }
  banner.textContent = `⚠️ CẢNH BÁO VI PHẠM: ${msg}`;
  banner.style.display = 'block';
  setTimeout(() => {
    if (banner) banner.style.display = 'none';
  }, 4000);
}

export function showProctoringModal(msg: string, resumeCallback: () => void): void {
  const modal = document.getElementById('proctoring-modal') || document.getElementById('anticheat-modal');
  if (!modal) {
    alert(`⚠️ CẢNH BÁO VI PHẠM LẦN 2: ${msg}\nBấm OK để tiếp tục làm bài.`);
    resumeCallback();
    return;
  }

  const txt = modal.querySelector('.proctoring-modal-text') || document.getElementById('anticheat-desc');
  if (txt) txt.textContent = msg;

  const pill = document.getElementById('anticheat-pill');
  if (pill) pill.textContent = 'Số lần vi phạm: 2/3 (Cảnh báo nghiêm trọng!)';

  modal.style.display = 'flex';

  const resumeBtn = modal.querySelector('#btn-proctoring-resume') || document.getElementById('anticheat-ack-btn');
  resumeBtn?.addEventListener(
    'click',
    () => {
      modal.style.display = 'none';
      resumeCallback();
    },
    { once: true },
  );
}
