/**
 * src/features/analytics/analytics-service.ts - Post-Exam Analytics & Export Service
 * Features: Radar Chart for Subject Mastery, Time Distribution Analysis, PDF/CSV/JSON Exports.
 */

import {
  Chart,
  RadarController,
  BarController,
  RadialLinearScale,
  PointElement,
  LineElement,
  BarElement,
  CategoryScale,
  LinearScale,
  Filler,
  Tooltip,
  Legend,
} from 'chart.js';
import type { Exam, ExamAttempt, ExamAnalyticsReport, SubjectSkillMastery, QuestionTimeAnalysis } from '../../shared/types';
import { escapeHtml, sanitizeCsvCell } from '../../shared/security/sanitizer';
import { scoreGdpt2018Question } from '../exam-engine/gdpt-scoring';

export interface ClassSubmissionRecord {
  candidateName: string;
  candidateSbd?: string;
  score: number;
  correctCount: number;
  totalQuestions: number;
  timeSpentSeconds: number;
  tabSwitches: number;
  submittedAt: string;
  answers: Record<string | number, unknown>;
}

export interface ClassProctorLogRecord {
  candidateName: string;
  eventType: string;
  detail: string;
  occurredAt: string;
}

export interface ScoreHistogramBin {
  label: string;
  count: number;
}

export interface MissedQuestionStat {
  questionIndex: number;
  questionText: string;
  missCount: number;
  missRatePercent: number;
}

// Register Chart.js components
Chart.register(
  RadarController,
  BarController,
  RadialLinearScale,
  PointElement,
  LineElement,
  BarElement,
  CategoryScale,
  LinearScale,
  Filler,
  Tooltip,
  Legend
);

export class AnalyticsService {
  private radarChartInstance: Chart | null = null;
  private timeChartInstance: Chart | null = null;

  /**
   * Compute comprehensive analytics report from attempt & exam
   */
  public generateReport(exam: Exam, attempt: ExamAttempt): ExamAnalyticsReport {
    const totalQuestions = exam.questions.length;
    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;
    let earnedPoints = 0;
    let maxPoints = 0;

    const subjectMap: Record<string, { correct: number; total: number }> = {};
    const timeDistribution: QuestionTimeAnalysis[] = [];

    exam.questions.forEach((q, idx) => {
      const timeSpent = attempt.timeSpentPerQuestion[idx] || 0;
      let isAnswered = false;
      let userAnswer: unknown;

      if (q.type === 'true_false' || q.type === 'true_false_group') {
        const tf = attempt.trueFalseAnswers?.[idx];
        userAnswer = tf;
        isAnswered = Boolean(tf && Object.values(tf).some((v) => v !== null && v !== undefined));
      } else if (q.type === 'short_answer' || q.type === 'fill_in') {
        const shortVal = attempt.shortAnswers?.[idx] ?? '';
        userAnswer = shortVal;
        isAnswered = shortVal.trim().length > 0;
      } else {
        const mcAnswers = attempt.answers[idx] || [];
        userAnswer = mcAnswers;
        isAnswered = mcAnswers.length > 0;
      }

      const graded = scoreGdpt2018Question(q, userAnswer);
      earnedPoints += graded.earnedPoints;
      maxPoints += graded.maxPoints;
      const isCorrect = isAnswered && graded.isFullyCorrect;

      if (!isAnswered) unansweredCount++;
      else if (isCorrect) correctCount++;
      else wrongCount++;

      // Subject classification
      const subj = q.subject || exam.subject || 'Tổng hợp';
      if (!subjectMap[subj]) {
        subjectMap[subj] = { correct: 0, total: 0 };
      }
      subjectMap[subj]!.total += 1;
      if (isCorrect) subjectMap[subj]!.correct += 1;

      timeDistribution.push({
        questionIndex: idx + 1,
        timeSpentSeconds: timeSpent,
        isCorrect,
        difficulty: q.difficulty,
      });
    });

    const subjectRadar: SubjectSkillMastery[] = Object.entries(subjectMap).map(([subject, stats]) => ({
      subject,
      correct: stats.correct,
      total: stats.total,
      masteryPercentage: stats.total > 0 ? Math.round((stats.correct / stats.total) * 100) : 0,
    }));

    const scorePercentage = maxPoints > 0 ? Math.round((earnedPoints / maxPoints) * 100) : 0;
    const totalTimeSpentSeconds = Object.values(attempt.timeSpentPerQuestion).reduce((a, b) => a + b, 0);
    const averageTimePerQuestion =
      totalQuestions > 0 ? Math.round(totalTimeSpentSeconds / totalQuestions) : 0;

    // AI/Analytical recommendations
    const recommendations: string[] = [];
    subjectRadar.forEach((s) => {
      if (s.masteryPercentage < 60) {
        recommendations.push(`Cần ôn tập thêm chuyên đề "${s.subject}" (Tỷ lệ chính xác: ${s.masteryPercentage}%).`);
      }
    });

    if (unansweredCount > 0) {
      recommendations.push(`Bạn còn ${unansweredCount} câu chưa kịp trả lời. Hãy rèn luyện kỹ năng phân bổ thời gian.`);
    }

    if (attempt.violations.length > 0) {
      recommendations.push(`Hệ thống ghi nhận ${attempt.violations.length} cảnh báo rời màn hình thi.`);
    }

    if (recommendations.length === 0) {
      recommendations.push('Xuất sắc! Bạn nắm vững kiến thức toàn bộ các chủ đề trong bài thi.');
    }

    return {
      attemptId: attempt.id,
      examTitle: exam.title,
      totalQuestions,
      correctCount,
      wrongCount,
      unansweredCount,
      scorePercentage,
      totalTimeSpentSeconds,
      averageTimePerQuestion,
      subjectRadar,
      timeDistribution,
      violations: attempt.violations,
      recommendations,
    };
  }

  /**
   * Render Subject Mastery Radar Chart
   */
  public renderRadarChart(canvas: HTMLCanvasElement, skills: SubjectSkillMastery[]): void {
    if (this.radarChartInstance) {
      this.radarChartInstance.destroy();
      this.radarChartInstance = null;
    }

    const labels = skills.length > 0 ? skills.map((s) => s.subject) : ['Tổng quát'];
    const data = skills.length > 0 ? skills.map((s) => s.masteryPercentage) : [100];

    this.radarChartInstance = new Chart(canvas, {
      type: 'radar',
      data: {
        labels,
        datasets: [
          {
            label: 'Độ thành thạo (%)',
            data,
            fill: true,
            backgroundColor: 'rgba(74, 155, 201, 0.25)',
            borderColor: '#4a9bc9',
            pointBackgroundColor: '#4a9bc9',
            pointBorderColor: '#ffffff',
            pointHoverBackgroundColor: '#ffffff',
            pointHoverBorderColor: '#4a9bc9',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          r: {
            angleLines: { color: 'rgba(188, 226, 245, 0.4)' },
            grid: { color: 'rgba(188, 226, 245, 0.4)' },
            pointLabels: {
              font: { size: 12, weight: 'bold', family: 'Nunito, sans-serif' },
              color: '#2a4a5a',
            },
            suggestedMin: 0,
            suggestedMax: 100,
          },
        },
        plugins: {
          legend: { display: false },
        },
      },
    });
  }

  /**
   * Render Question Time Distribution Bar Chart
   */
  public renderTimeDistributionChart(canvas: HTMLCanvasElement, times: QuestionTimeAnalysis[]): void {
    if (this.timeChartInstance) {
      this.timeChartInstance.destroy();
      this.timeChartInstance = null;
    }

    const labels = times.map((t) => `C${t.questionIndex}`);
    const data = times.map((t) => t.timeSpentSeconds);
    const backgroundColors = times.map((t) => (t.isCorrect ? 'rgba(93, 190, 138, 0.75)' : 'rgba(239, 68, 68, 0.75)'));

    this.timeChartInstance = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Thời gian (giây)',
            data,
            backgroundColor: backgroundColors,
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            grid: { display: false },
            ticks: { font: { size: 11, family: 'Nunito, sans-serif' } },
          },
          y: {
            title: { display: true, text: 'Giây / câu' },
            ticks: { font: { size: 11, family: 'Nunito, sans-serif' } },
          },
        },
        plugins: {
          legend: { display: false },
        },
      },
    });
  }

  /**
   * Build Unicode Vietnamese + KaTeX Printable A4 Report HTML (replaces ASCII-stripped jsPDF)
   */
  public buildPrintableReportHtml(exam: Exam, report?: ExamAnalyticsReport): string {
    const questionsHtml = (exam.questions || [])
      .map((q, idx) => {
        const optsHtml = (q.options || [])
          .map((opt, oIdx) => {
            const letter = String.fromCharCode(65 + oIdx);
            const isAns = q.correctAnswer?.includes(oIdx);
            return `<li style="margin: 3px 0; ${isAns ? 'font-weight:700; color:#15803d;' : ''}">${letter}. ${escapeHtml(opt)}${isAns ? ' ✓' : ''}</li>`;
          })
          .join('');
        return `
          <div style="margin-bottom: 14px; page-break-inside: avoid;">
            <div style="font-weight: 700;">Câu ${idx + 1}: ${escapeHtml(q.text)}</div>
            ${optsHtml ? `<ul style="list-style:none; padding-left: 14px; margin: 4px 0;">${optsHtml}</ul>` : ''}
            ${q.shortAnswerKey ? `<div style="color:#15803d; font-size:0.9rem;">Đáp án: ${escapeHtml(q.shortAnswerKey)}</div>` : ''}
          </div>
        `;
      })
      .join('');

    const summaryHtml = report
      ? `<div style="border:1px solid #cbd5e1; border-radius:8px; padding:12px 16px; margin-bottom:18px; background:#f8fafc;">
           <strong>Kết quả:</strong> ${report.scorePercentage}/100 điểm • Đúng ${report.correctCount}/${report.totalQuestions} câu • Thời gian: ${Math.round(report.totalTimeSpentSeconds / 60)} phút • Vi phạm: ${report.violations.length}
         </div>`
      : '';

    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(exam.title)} - Báo cáo OmniQuiz</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: 'Nunito', 'Segoe UI', Arial, sans-serif; color: #0f172a; line-height: 1.5; font-size: 11pt; }
    h1 { font-size: 16pt; text-align: center; margin-bottom: 6px; }
    .meta { text-align: center; color: #475569; margin-bottom: 16px; font-size: 10pt; }
  </style>
</head>
<body>
  <h1>PHIẾU BÀI THI & BÁO CÁO KẾT QUẢ</h1>
  <div class="meta">Đề thi: <strong>${escapeHtml(exam.title)}</strong> | Môn: ${escapeHtml(exam.subject)} | Thời gian: ${exam.durationMinutes} phút</div>
  ${summaryHtml}
  <hr style="border:none; border-top:1px solid #cbd5e1; margin: 12px 0 18px;" />
  ${questionsHtml}
</body>
</html>`;
  }

  /**
   * Export Result & Exam to Printable Unicode PDF Document (Preserves Vietnamese accents & KaTeX)
   */
  public exportExamToPDF(exam: Exam, report?: ExamAnalyticsReport): void {
    const html = this.buildPrintableReportHtml(exam, report);
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      const win = window.open('', '_blank', 'width=900,height=700');
      if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
        win.focus();
        setTimeout(() => win.print(), 250);
      }
    }
  }

  public computeScoreHistogram(scores10: number[]): ScoreHistogramBin[] {
    const bins: ScoreHistogramBin[] = [
      { label: '0 - <2', count: 0 },
      { label: '2 - <4', count: 0 },
      { label: '4 - <5', count: 0 },
      { label: '5 - <6.5', count: 0 },
      { label: '6.5 - <8', count: 0 },
      { label: '8 - <9', count: 0 },
      { label: '9 - 10', count: 0 },
    ];
    for (const s of scores10) {
      if (s < 2) bins[0]!.count++;
      else if (s < 4) bins[1]!.count++;
      else if (s < 5) bins[2]!.count++;
      else if (s < 6.5) bins[3]!.count++;
      else if (s < 8) bins[4]!.count++;
      else if (s < 9) bins[5]!.count++;
      else bins[6]!.count++;
    }
    return bins;
  }

  public computeTopMissedQuestions(
    exam: Exam,
    submissions: ClassSubmissionRecord[],
    topN: number = 5
  ): MissedQuestionStat[] {
    if (submissions.length === 0) return [];
    const stats = exam.questions.map((q, idx) => {
      let missed = 0;
      for (const sub of submissions) {
        const ans = sub.answers[q.id] ?? sub.answers[idx] ?? sub.answers[q.index];
        const graded = scoreGdpt2018Question(q, ans);
        if (!graded.isFullyCorrect) missed++;
      }
      return {
        questionIndex: idx + 1,
        questionText: q.text,
        missCount: missed,
        missRatePercent: Math.round((missed / submissions.length) * 100),
      };
    });
    return stats.sort((a, b) => b.missCount - a.missCount).slice(0, topN);
  }

  /**
   * Build 3-sheet ExcelJS Workbook:
   * 1. Bảng điểm tổng hợp
   * 2. Chi tiết đúng/sai theo từng câu
   * 3. Nhật ký giám sát & vi phạm
   */
  public async buildClassGradebookWorkbook(
    exam: Exam,
    submissions: ClassSubmissionRecord[],
    proctorLogs: ClassProctorLogRecord[]
  ) {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'OmniQuiz PRO';

    // Sheet 1: Summary
    const s1 = wb.addWorksheet('1. Bảng điểm tổng hợp');
    s1.addRow(['STT', 'Họ và tên', 'SBD', 'Điểm (thang 10)', 'Số câu đúng', 'Tổng câu', 'Thời gian (giây)', 'Vi phạm', 'Thời điểm nộp']);
    submissions.forEach((sub, idx) => {
      s1.addRow([
        idx + 1,
        sub.candidateName,
        sub.candidateSbd || '--',
        sub.score,
        sub.correctCount,
        sub.totalQuestions,
        sub.timeSpentSeconds,
        sub.tabSwitches,
        sub.submittedAt,
      ]);
    });

    // Sheet 2: Per-question breakdown
    const s2 = wb.addWorksheet('2. Chi tiết đúng-sai');
    s2.addRow(['Họ và tên', 'SBD', ...exam.questions.map((_q, i) => `Câu ${i + 1}`)]);
    submissions.forEach((sub) => {
      const cells = exam.questions.map((q, i) => {
        const ans = sub.answers[q.id] ?? sub.answers[i] ?? sub.answers[q.index];
        const res = scoreGdpt2018Question(q, ans);
        return res.isFullyCorrect ? 'Đúng' : `${res.earnedPoints}/${res.maxPoints}`;
      });
      s2.addRow([sub.candidateName, sub.candidateSbd || '--', ...cells]);
    });

    // Sheet 3: Proctoring Audit Logs
    const s3 = wb.addWorksheet('3. Nhật ký giám sát');
    s3.addRow(['STT', 'Thí sinh', 'Loại sự kiện', 'Chi tiết', 'Thời gian']);
    proctorLogs.forEach((log, idx) => {
      s3.addRow([idx + 1, log.candidateName, log.eventType, log.detail, log.occurredAt]);
    });

    return wb;
  }

  public async exportClassGradebookXlsx(
    exam: Exam,
    submissions: ClassSubmissionRecord[],
    proctorLogs: ClassProctorLogRecord[]
  ): Promise<void> {
    const wb = await this.buildClassGradebookWorkbook(exam, submissions, proctorLogs);
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(exam.title || 'Bang_Diem').replace(/\s+/g, '_')}_Azota_3Sheets.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  /**
   * Export CSV Gradebook
   */
  public exportCSVGradebook(report: ExamAnalyticsReport): void {
    const escapeCell = (val: string) => `"${sanitizeCsvCell(val).replace(/"/g, '""')}"`;
    const rows = [
      ['Câu số', 'Thời gian làm (giây)', 'Kết quả', 'Độ khó'],
      ...report.timeDistribution.map((t) => [
        t.questionIndex.toString(),
        t.timeSpentSeconds.toString(),
        t.isCorrect ? 'ĐÚNG' : 'SAI',
        escapeCell(t.difficulty || 'Bình thường'),
      ]),
    ];

    const csvContent = '\uFEFF' + rows.map((e) => e.join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${report.examTitle.replace(/\s+/g, '_')}_Bang_Diem.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  /**
   * Export Full Review JSON Package
   */
  public exportJSONReview(exam: Exam, attempt: ExamAttempt, report: ExamAnalyticsReport): void {
    const data = {
      version: '2.5.0',
      exportedAt: new Date().toISOString(),
      exam,
      attempt,
      report,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${exam.title.replace(/\s+/g, '_')}_Review.json`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}

export const analyticsService = new AnalyticsService();
