import type { ExamAnalyticsReport } from '../shared/types';
import type { AttemptSyncStatus } from '../shared/db/offline-queue';
import { escapeHtml } from '../shared/security/sanitizer';

export interface ResultsModalOptions {
  syncStatus?: AttemptSyncStatus | null;
  onRetrySync?: () => void | Promise<void>;
}

const SYNC_ICONS: Record<string, string> = {
  syncing:
    '<svg class="sync-status-icon sync-spin" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>',
  synced:
    '<svg class="sync-status-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  offline_saved:
    '<svg class="sync-status-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  error:
    '<svg class="sync-status-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
};

function ensureSyncBannerElement(): HTMLElement | null {
  let banner = document.getElementById('modal-sync-status');
  if (banner) return banner;

  const modal = document.getElementById('results-modal') || document.getElementById('summary-modal');
  const content = modal?.querySelector('.modal-content');
  if (!content) return null;

  banner = document.createElement('div');
  banner.id = 'modal-sync-status';
  banner.className = 'sync-status-banner';
  banner.setAttribute('role', 'status');
  banner.setAttribute('aria-live', 'polite');
  banner.setAttribute('aria-atomic', 'true');

  const actions = content.querySelector('.modal-actions');
  if (actions && actions.parentNode === content) {
    content.insertBefore(banner, actions);
  } else {
    content.appendChild(banner);
  }
  return banner;
}

/**
 * Render accessible, high-contrast Sync / Offline / Retry status banner in the Results Modal.
 */
export function renderSyncStatusBanner(
  status: AttemptSyncStatus | null,
  onRetrySync?: () => void | Promise<void>
): void {
  const banner = ensureSyncBannerElement();
  if (!banner) return;

  if (!status || status.state === 'idle') {
    banner.style.display = 'none';
    banner.removeAttribute('data-sync-state');
    banner.setAttribute('aria-busy', 'false');
    banner.innerHTML = '';
    return;
  }

  const { state, pendingCount, lastError } = status;
  banner.style.display = 'flex';
  banner.dataset.syncState = state;
  banner.className = `sync-status-banner sync-state-${state}`;
  banner.setAttribute('aria-busy', state === 'syncing' ? 'true' : 'false');

  let title = '';
  let detail = '';
  let showRetry = false;

  if (state === 'syncing') {
    title = 'Đang đồng bộ kết quả lên máy chủ...';
    detail = 'Dữ liệu đã được lưu cục bộ an toàn trong lúc gửi.';
  } else if (state === 'synced') {
    title = 'Đã đồng bộ an toàn lên đám mây';
    detail =
      pendingCount > 0
        ? `Còn ${pendingCount} mục khác trong hàng đợi chờ gửi.`
        : 'Kết quả của bạn đã được lưu trữ đầy đủ.';
  } else if (state === 'offline_saved') {
    title = 'Đã lưu an toàn trên máy — chờ mạng';
    detail =
      pendingCount > 1
        ? `Có ${pendingCount} bài thi đang chờ kết nối để tự động đồng bộ.`
        : 'Hệ thống sẽ tự động đồng bộ ngay khi có mạng trở lại.';
    showRetry = true;
  } else {
    title = 'Đồng bộ lỗi';
    detail = lastError
      ? `Bài làm vẫn an toàn trên máy (${escapeHtml(lastError)}).`
      : 'Bài làm vẫn được lưu an toàn trên máy. Vui lòng thử đồng bộ lại.';
    showRetry = true;
  }

  const iconSvg = SYNC_ICONS[state] ?? SYNC_ICONS.offline_saved;

  banner.innerHTML = `
    <div class="sync-status-body">
      <span class="sync-status-icon-wrap">${iconSvg}</span>
      <div class="sync-status-copy">
        <div class="sync-status-title">${title}</div>
        <div class="sync-status-detail">${detail}</div>
      </div>
    </div>
    ${
      showRetry
        ? `<button type="button" id="btn-retry-cloud-sync" class="btn-sync-retry" aria-label="Thử đồng bộ lại kết quả lên máy chủ">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
            <span>Thử đồng bộ lại</span>
          </button>`
        : ''
    }
  `;

  if (showRetry && onRetrySync) {
    const retryBtn = banner.querySelector<HTMLButtonElement>('#btn-retry-cloud-sync');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        retryBtn.disabled = true;
        retryBtn.setAttribute('aria-busy', 'true');
        void Promise.resolve(onRetrySync()).finally(() => {
          if (retryBtn.isConnected) {
            retryBtn.disabled = false;
            retryBtn.setAttribute('aria-busy', 'false');
          }
        });
      });
    }
  }
}

export function showResultsModal(
  report: ExamAnalyticsReport,
  options?: ResultsModalOptions
): void {
  const modal = document.getElementById('results-modal') || document.getElementById('summary-modal');
  if (!modal) return;

  const rankEl = document.getElementById('modal-anime-rank-badge');
  const pct = report.scorePercentage;
  let rankBadge = 'D';
  let rankColor = '#94a3b8';
  let rankTitle = '🌱 Học Viên Tập Sự (Rank D)';
  if (pct >= 90) {
    rankBadge = 'S';
    rankColor = '#fbbf24';
    rankTitle = '👑 Huyền Thoại Tri Thức (S-Rank)';
  } else if (pct >= 80) {
    rankBadge = 'A';
    rankColor = '#a855f7';
    rankTitle = '⚡ Đại Pháp Sư Luyện Đề (A-Rank)';
  } else if (pct >= 65) {
    rankBadge = 'B';
    rankColor = '#00f0ff';
    rankTitle = '⚔️ Hiệp Sĩ Khảo Thí (B-Rank)';
  } else if (pct >= 50) {
    rankBadge = 'C';
    rankColor = '#22c55e';
    rankTitle = '🛡️ Vệ Binh Ôn Thi (C-Rank)';
  }

  if (rankEl) {
    rankEl.innerHTML = `
      <div style="display: inline-flex; align-items: center; gap: 8px; background: rgba(15, 23, 42, 0.7); border: 1.5px solid ${rankColor}; padding: 6px 16px; border-radius: 999px; margin-bottom: 8px; box-shadow: 0 0 15px ${rankColor}44;">
        <span style="background: ${rankColor}; color: #090d16; font-weight: 900; font-size: 0.95rem; width: 26px; height: 26px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;">${rankBadge}</span>
        <strong style="color: ${rankColor}; font-size: 0.92rem;">${rankTitle}</strong>
      </div>
    `;
  }

  const scoreCircle = document.getElementById('modal-score-num') || document.getElementById('modal-score');
  if (scoreCircle) scoreCircle.textContent = `${report.scorePercentage}`;

  const txtCorrect = document.getElementById('stat-modal-correct') || document.getElementById('modal-correct');
  if (txtCorrect) txtCorrect.textContent = `${report.correctCount}`;

  const txtWrong = document.getElementById('stat-modal-wrong') || document.getElementById('modal-incorrect');
  if (txtWrong) txtWrong.textContent = `${report.wrongCount}`;

  const txtUnattempted = document.getElementById('modal-unattempted');
  if (txtUnattempted) txtUnattempted.textContent = `${report.unansweredCount}`;

  const txtTime = document.getElementById('stat-modal-time') || document.getElementById('modal-pacing');
  if (txtTime) {
    txtTime.textContent = report.averageTimePerQuestion > 0
      ? `${Math.round(report.averageTimePerQuestion)}s/câu`
      : '--';
  }

  const violationsEl = document.getElementById('modal-violations');
  if (violationsEl) {
    violationsEl.textContent = `${report.violations.length}`;
    const boxViolations = document.getElementById('modal-box-violations');
    if (boxViolations) boxViolations.style.display = report.violations.length > 0 ? 'block' : 'none';
  }

  if (options?.syncStatus !== undefined) {
    renderSyncStatusBanner(options.syncStatus, options.onRetrySync);
  }

  const radarCanvas = document.getElementById('radar-canvas') as HTMLCanvasElement | null;
  if (radarCanvas) {
    void import('../features/analytics/analytics-service').then(({ analyticsService }) => {
      analyticsService.renderRadarChart(radarCanvas, report.subjectRadar);
    });
  }

  const timeCanvas = document.getElementById('time-dist-canvas') as HTMLCanvasElement | null;
  if (timeCanvas) {
    void import('../features/analytics/analytics-service').then(({ analyticsService }) => {
      analyticsService.renderTimeDistributionChart(timeCanvas, report.timeDistribution);
    });
  }

  modal.style.display = 'flex';
}
