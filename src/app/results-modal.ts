import type { ExamAnalyticsReport } from '../shared/types';

export function showResultsModal(report: ExamAnalyticsReport): void {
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
