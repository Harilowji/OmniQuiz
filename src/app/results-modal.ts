/**
 * src/app/results-modal.ts
 * FPT FE Results Modal — 10.00 scale, PASS (>= 4.0) / FAIL (< 4.0), Retry Wrong & Flagged loops.
 */

import type { ExamResultSummary } from '../shared/types';
import { escapeHtml } from '../shared/security/sanitizer';

export interface ResultsModalCallbacks {
  onReview?: () => void;
  onRetryWrong?: () => void;
  onRetryFlagged?: () => void;
  onNewQuiz?: () => void;
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}p ${secs.toString().padStart(2, '0')}s`;
}

export function showResultsModal(
  summary: ExamResultSummary,
  callbacks?: ResultsModalCallbacks
): void {
  const modal = document.getElementById('summary-modal');
  if (!modal) return;

  const titleEl = document.getElementById('modal-title');
  if (titleEl) {
    titleEl.textContent = summary.passed ? 'Hoàn thành bài thi FE!' : 'Chưa đạt mốc qua môn FE';
  }

  const subtitleEl = document.getElementById('modal-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = summary.examTitle;
  }

  const scoreEl = document.getElementById('modal-score');
  if (scoreEl) {
    scoreEl.textContent = summary.score10.toFixed(2);
  }

  const statusBadgeEl = document.getElementById('modal-fe-status-badge');
  if (statusBadgeEl) {
    const safeNote = summary.safePass
      ? '<span class="fe-safe-pass-note">Mốc an toàn ≥ 5.00</span>'
      : summary.passed
        ? '<span class="fe-borderline-note">Đạt mốc FE (4.00–4.99), nên ôn thêm để vượt 5.00</span>'
        : '<span class="fe-fail-note">Cần đạt tối thiểu 4.00/10 để PASS FE</span>';

    statusBadgeEl.innerHTML = `
      <div class="fe-status-pill ${summary.passed ? 'fe-pass' : 'fe-fail'}" data-fe-status="${summary.passed ? 'PASS' : 'FAIL'}">
        ${summary.passed ? '✓ PASS FE (≥ 4.0)' : '✗ FAIL (< 4.0)'}
      </div>
      ${safeNote}
    `;
  }

  const scoreCircle = modal.querySelector('.score-circle');
  if (scoreCircle) {
    scoreCircle.classList.toggle('score-pass', summary.passed);
    scoreCircle.classList.toggle('score-fail', !summary.passed);
  }

  const elCorrect = document.getElementById('modal-correct');
  if (elCorrect) elCorrect.textContent = String(summary.correctCount);

  const elWrong = document.getElementById('modal-incorrect');
  if (elWrong) elWrong.textContent = String(summary.wrongCount);

  const elUnanswered = document.getElementById('modal-unattempted');
  if (elUnanswered) elUnanswered.textContent = String(summary.unansweredCount);

  const elPacing = document.getElementById('modal-pacing');
  if (elPacing) {
    elPacing.textContent =
      summary.totalTimeSpentSeconds > 0
        ? `${formatDuration(summary.totalTimeSpentSeconds)} (${summary.averageTimePerQuestion}s/câu)`
        : '--';
  }

  // Prominent Retry Wrong Questions button
  const btnRetryWrong = document.getElementById('btn-modal-retry-wrong') as HTMLButtonElement | null;
  if (btnRetryWrong) {
    const missedCount = summary.missedQuestionIndices.length;
    if (missedCount > 0) {
      btnRetryWrong.style.display = 'inline-flex';
      btnRetryWrong.textContent = `Làm lại ngay các câu sai (${missedCount} câu)`;
      btnRetryWrong.onclick = () => callbacks?.onRetryWrong?.();
    } else {
      btnRetryWrong.style.display = 'none';
      btnRetryWrong.onclick = null;
    }
  }

  // Retry Flagged Questions button
  const btnRetryFlagged = document.getElementById('btn-modal-retry-flagged') as HTMLButtonElement | null;
  if (btnRetryFlagged) {
    const flaggedCount = summary.flaggedQuestionIndices.length;
    if (flaggedCount > 0) {
      btnRetryFlagged.style.display = 'inline-flex';
      btnRetryFlagged.textContent = `Làm lại các câu đã cắm cờ (${flaggedCount} câu)`;
      btnRetryFlagged.onclick = () => callbacks?.onRetryFlagged?.();
    } else {
      btnRetryFlagged.style.display = 'none';
      btnRetryFlagged.onclick = null;
    }
  }

  const btnReview = document.getElementById('txt-modal-review');
  if (btnReview && callbacks?.onReview) {
    btnReview.onclick = () => callbacks.onReview?.();
  }

  const btnNew = document.getElementById('txt-modal-new-quiz');
  if (btnNew && callbacks?.onNewQuiz) {
    btnNew.onclick = () => callbacks.onNewQuiz?.();
  }

  // Accuracy summary text
  const accuracyMeta = document.getElementById('modal-accuracy-meta');
  if (accuracyMeta) {
    accuracyMeta.textContent = `Đúng ${summary.correctCount}/${summary.totalQuestions} câu (${escapeHtml(
      String(summary.scorePercentage)
    )}%)`;
  }

  modal.style.display = 'flex';
}
