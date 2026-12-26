/**
 * @vitest-environment jsdom
 * tests/unit/production-polish-2026.test.ts
 * Regression suite for Production-Grade Polish audit:
 * - KaTeX trust:false & stored/imported DOM XSS defense across editors, views, mascot, guild, classroom
 * - CSV Formula Injection (CWE-1236) neutralization & safe URL validation
 * - GDPT 2018 3-part grading, violation persistence, and non-double-counted per-question timing
 * - Event listener cleanup, BossRaid guildTitle persistence, QuestionStudio first-run API key, and infra hardening
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KaTeXRenderer } from '../../src/shared/renderers/katex';
import { sanitizeCsvCell, sanitizeSafeUrl } from '../../src/shared/security/sanitizer';
import { ExamStateMachine } from '../../src/features/exam-engine/exam-state-machine';
import { analyticsService } from '../../src/features/analytics/analytics-service';
import { practiceView } from '../../src/features/study-modes/practice/practice-view';
import { examView } from '../../src/features/study-modes/exam/exam-view';
import { animeMascot } from '../../src/features/mascot/anime-mascot';
import { guildCardManager } from '../../src/features/gamification/guild-card';
import { bossRaidEngine } from '../../src/features/arena/boss-raid-engine';
import { classroomManager } from '../../src/features/classroom/classroom-manager';
import { smartReviewEditor } from '../../src/features/parser/smart-review-editor';
import { questionStudio } from '../../src/features/editor/question-studio';
import { questionNavigator } from '../../src/features/exam-engine/question-navigator';
import { localDB } from '../../src/shared/db/dexie-db';
import { supabaseSync } from '../../src/shared/db/supabase';
import type { Exam, Question } from '../../src/shared/types';

const mockStorage: Record<string, string> = {};
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => mockStorage[key] ?? null,
    setItem: (key: string, val: string) => { mockStorage[key] = String(val); },
    removeItem: (key: string) => { delete mockStorage[key]; },
    clear: () => {
      for (const k of Object.keys(mockStorage)) delete mockStorage[k];
    },
  },
  writable: true,
  configurable: true,
});

describe('Security Hardening: KaTeX, XSS Sinks, Safe URL & CSV Formula Injection', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('disables KaTeX trust:true so \\href{javascript:...} and \\htmlStyle cannot render clickable JS payloads', () => {
    const evilHref = KaTeXRenderer.renderTextWithMath('$\\href{javascript:alert(1)}{click}$');
    expect(evilHref).not.toContain('href="javascript:');
    expect(evilHref).not.toContain('<a ');

    const normalMath = KaTeXRenderer.renderTextWithMath('Tính $x^2 + 1$');
    expect(normalMath).toContain('katex');
  });

  it('validates safe URLs and rejects javascript:, vbscript:, data:text/html, and protocol-relative URLs', () => {
    expect(sanitizeSafeUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeSafeUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeSafeUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeSafeUrl('//evil.example/x.png')).toBe('');

    expect(sanitizeSafeUrl('https://cdn.example.com/diagram.png')).toBe('https://cdn.example.com/diagram.png');
    expect(sanitizeSafeUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(sanitizeSafeUrl('assets/logo.png')).toBe('assets/logo.png');
    expect(sanitizeSafeUrl('blob:https://omniquiz.app/abc-123')).toBe('blob:https://omniquiz.app/abc-123');
  });

  it('neutralizes CSV/Excel formula injection while preserving plain negative numbers and --', () => {
    expect(sanitizeCsvCell('=HYPERLINK("https://evil.test","Click")')).toBe('\'=HYPERLINK("https://evil.test","Click")');
    expect(sanitizeCsvCell('+cmd|\' /C calc\'!A0')).toBe('\'+cmd|\' /C calc\'!A0');
    expect(sanitizeCsvCell('@SUM(1+1)*cmd')).toBe('\'@SUM(1+1)*cmd');
    expect(sanitizeCsvCell('-1+1')).toBe('\'-1+1');
    expect(sanitizeCsvCell('\t=1+1')).toBe('\'\t=1+1');

    expect(sanitizeCsvCell('-12.5')).toBe('-12.5');
    expect(sanitizeCsvCell('-4')).toBe('-4');
    expect(sanitizeCsvCell('--')).toBe('--');
    expect(sanitizeCsvCell('Nguyễn Văn A')).toBe('Nguyễn Văn A');
  });

  it('sanitizes SmartReviewEditor live KaTeX preview and strips javascript: image URLs', () => {
    const modal = document.createElement('div');
    modal.id = 'smart-review-modal';
    document.body.appendChild(modal);

    const maliciousExam: Exam = {
      id: 'xss_exam',
      title: '<img src=x onerror=alert(1)>',
      subject: 'Toán',
      durationMinutes: 15,
      totalQuestions: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [
        {
          id: 'q1',
          index: 1,
          type: 'single',
          text: 'Tính $x^2$ <img src=x onerror="window.__xss=1"><script>window.__xss=2</script>',
          options: ['A', 'B', 'C', 'D'],
          correctAnswer: [0],
          mediaUrl: 'javascript:alert(1)',
        },
      ],
    };

    smartReviewEditor.open(
      { exam: maliciousExam, warnings: [], rawExtractedText: '' },
      () => {}
    );

    const preview = document.getElementById('math-preview-q-1');
    expect(preview).not.toBeNull();
    expect(preview?.innerHTML).not.toContain('onerror');
    expect(preview?.innerHTML).not.toContain('<script');
    expect(modal.innerHTML).not.toContain('src="javascript:');
  });

  it('sanitizes PracticeView.openAiDeepExplain and AnimeMascot.explainWrongAnswer against XSS', () => {
    const evilQ: Question = {
      id: 'q_evil',
      index: 1,
      type: 'single',
      text: 'Cho $a=1$ <img src=x onerror="alert(1)">',
      options: ['A', 'B'],
      correctAnswer: [0],
      explanation: 'Lời giải <svg onload="alert(2)"></svg><script>alert(3)</script>',
    };

    practiceView.openAiDeepExplain(evilQ);
    const explainModal = document.getElementById('ai-sensei-explain-modal');
    expect(explainModal?.innerHTML).not.toContain('onerror');
    expect(explainModal?.innerHTML).not.toContain('onload');
    expect(explainModal?.innerHTML).not.toContain('<script');

    animeMascot.init();
    animeMascot.setEnabled(true);
    animeMascot.explainWrongAnswer(
      evilQ.text,
      'A',
      'Xem $x$ <img src=x onerror="alert(99)">'
    );
    const bubbleText = document.getElementById('mascot-bubble-text');
    expect(bubbleText?.innerHTML).not.toContain('onerror');
  });

  it('escapes GuildCard username and ClassroomManager roomCode, updating stale roomCode on reopen', () => {
    const guildEl = document.createElement('div');
    (guildCardManager as unknown as { profile: { username: string } }).profile.username =
      '<img src=x onerror=alert(1)>';
    guildCardManager.renderTo(guildEl);
    expect(guildEl.innerHTML).not.toContain('<img');
    expect(guildEl.textContent).toContain('<img src=x onerror=alert(1)>');

    classroomManager.showTeacherDashboardModal('<script>x</script>');
    const badge = document.getElementById('proctor-modal-room-code');
    expect(badge?.innerHTML).not.toContain('<script>');
    expect(badge?.textContent).toBe('#<script>x</script>');

    // Reopening for a second room must update the header badge instead of showing stale PIN
    classroomManager.showTeacherDashboardModal('654321');
    expect(document.getElementById('proctor-modal-room-code')?.textContent).toBe('#654321');
    classroomManager.leaveRoom();
  });
});

describe('Exam Engine: GDPT 2018 3-Part Grading, Violations & Per-Question Timing', () => {
  beforeEach(() => {
    vi.spyOn(localDB, 'saveActiveSession').mockResolvedValue(undefined);
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('att_id');
    vi.spyOn(supabaseSync, 'syncAttemptToCloud').mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('grades MC, GDPT 2018 True/False partial scores, and Short Answer accurately without empty-key false positives', async () => {
    const gdptExam: Exam = {
      id: 'gdpt_mix',
      title: 'Đề hỗn hợp GDPT 2018',
      subject: 'Toán',
      durationMinutes: 45,
      totalQuestions: 4,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [
        {
          id: 'q_mc',
          index: 1,
          type: 'multiple_choice',
          text: '1 + 1 = ?',
          options: ['1', '2', '3', '4'],
          correctAnswer: [1],
          points: 0.25,
        },
        {
          id: 'q_tf',
          index: 2,
          type: 'true_false_group',
          text: 'Xét tính đúng sai:',
          options: [],
          correctAnswer: [],
          points: 1.0,
          subItems: [
            { id: 'a', text: 'a', isCorrect: true },
            { id: 'b', text: 'b', isCorrect: false },
            { id: 'c', text: 'c', isCorrect: true },
            { id: 'd', text: 'd', isCorrect: false },
          ],
        },
        {
          id: 'q_short',
          index: 3,
          type: 'short_answer',
          text: 'Nhập 12.5',
          options: [],
          correctAnswer: [],
          shortAnswerKey: '12.5',
          points: 0.5,
        },
        {
          id: 'q_empty_key',
          index: 4,
          type: 'multiple_choice',
          text: 'Câu chưa có key',
          options: ['A', 'B'],
          correctAnswer: [],
          points: 0.25,
        },
      ],
    };

    const fsm = new ExamStateMachine();
    await fsm.startSession(gdptExam, 'exam', {
      onStateChange: () => {},
      onTimerTick: () => {},
      onAnswerChange: () => {},
      onAutoSaved: () => {},
      onExamSubmitted: () => {},
    });

    // Q1 MC correct -> 0.25 / 0.25
    fsm.selectAnswer(0, 1);
    // Q2 True/False: 3/4 sub-items correct -> 0.50 / 1.00 (partial credit, not fully correct)
    fsm.setTrueFalseAnswer(1, 'a', true);
    fsm.setTrueFalseAnswer(1, 'b', false);
    fsm.setTrueFalseAnswer(1, 'c', true);
    fsm.setTrueFalseAnswer(1, 'd', true); // wrong
    // Q3 Short answer with Vietnamese comma decimal -> 0.50 / 0.50
    fsm.setShortAnswer(2, '12,5');
    // Q4 left unanswered (empty correctAnswer must NOT match empty userAnswer)

    const finalized = await fsm.submit();
    // Total max points = 0.25 + 1.0 + 0.5 + 0.25 = 2.0
    // Earned points = 0.25 + 0.50 + 0.50 + 0 = 1.25 -> 62.5% -> rounded 63
    expect(finalized?.score).toBe(63);
    expect(finalized?.accuracy).toBe(50); // 2 fully correct (Q1, Q3) out of 4

    // Analytics report must match FSM scoring
    const report = analyticsService.generateReport(gdptExam, finalized!);
    expect(report.scorePercentage).toBe(63);
    expect(report.correctCount).toBe(2);
    expect(report.wrongCount).toBe(1);
    expect(report.unansweredCount).toBe(1);

    fsm.reset();
  });

  it('persists proctoring violations into attempt.violations and avoids double-counting per-question timing', async () => {
    vi.useFakeTimers();
    const exam: Exam = {
      id: 'timing_exam',
      title: 'Timing & Violations',
      subject: 'Lý',
      durationMinutes: 10,
      totalQuestions: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [
        { id: 'q1', index: 1, type: 'single', text: 'Q1', options: ['A', 'B'], correctAnswer: [0] },
      ],
    };

    const fsm = new ExamStateMachine();
    await fsm.startSession(exam, 'exam', {
      onStateChange: () => {},
      onTimerTick: () => {},
      onAnswerChange: () => {},
      onAutoSaved: () => {},
      onExamSubmitted: () => {},
    });

    vi.advanceTimersByTime(5000);
    fsm.selectAnswer(0, 0); // +5s
    vi.advanceTimersByTime(3000);
    fsm.selectAnswer(0, 1); // +3s (must be 8s total, NOT 5 + 8 = 13s!)

    fsm.recordViolation({
      id: 'v1',
      type: 'tab_blur',
      timestamp: Date.now(),
      detail: 'Rời cửa sổ thi',
      tier: 1,
    });
    // Duplicate ID should be ignored
    fsm.recordViolation({
      id: 'v1',
      type: 'tab_blur',
      timestamp: Date.now(),
      detail: 'Rời cửa sổ thi',
      tier: 1,
    });

    const finalized = await fsm.submit();
    expect(finalized?.timeSpentPerQuestion[0]).toBe(8);
    expect(finalized?.violations).toHaveLength(1);
    expect(finalized?.violations[0]?.type).toBe('tab_blur');

    fsm.reset();
  });
});

describe('Stability Fixes: Listener Cleanup, Boss Title Persistence, Studio Key & Infra', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists unlocked Boss Raid title via GuildCardManager.setGuildTitle', () => {
    const exam: Exam = {
      id: 'boss_ex',
      title: 'Boss Test',
      subject: 'Toán',
      durationMinutes: 10,
      totalQuestions: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [{ id: 'q1', index: 1, type: 'single', text: 'Q', options: ['A', 'B'], correctAnswer: [0] }],
    };
    const boss = bossRaidEngine.getBossById('quantum_entity');
    bossRaidEngine.initRaid(boss, exam);
    const result = bossRaidEngine.finalizeRaid(95);

    expect(result?.isVictorious).toBe(true);
    expect(guildCardManager.getProfile().guildTitle).toBe(boss.titleAwarded);
    bossRaidEngine.endRaid();
  });

  it('cleans up previous touch-swipe listeners when PracticeView re-renders', () => {
    const container = document.createElement('div');
    container.id = 'practice-view-container';
    document.body.appendChild(container);

    const cleanupSpy = vi.fn();
    vi.spyOn(questionNavigator, 'bindTouchSwipe').mockReturnValue(cleanupSpy);

    const exam: Exam = {
      id: 'prac_leak',
      title: 'Practice',
      subject: 'Toán',
      durationMinutes: 10,
      totalQuestions: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [{ id: 'q1', index: 1, type: 'single', text: 'Q', options: ['A', 'B'], correctAnswer: [0] }],
    };

    practiceView.init(exam, 'practice-view-container');
    practiceView.render();
    practiceView.render();

    // Re-rendering twice must invoke previous cleanup twice (no leaked touch listeners)
    expect(cleanupSpy).toHaveBeenCalledTimes(2);
  });

  it('routes ExamView topbar submit button through #finish-btn confirmation handler', () => {
    document.body.innerHTML = `
      <button id="finish-btn" type="button">Nộp bài</button>
      <div id="exam-view-container"></div>
    `;
    const finishSpy = vi.fn();
    document.getElementById('finish-btn')?.addEventListener('click', finishSpy);

    const exam: Exam = {
      id: 'topbar_ex',
      title: 'Topbar Test',
      subject: 'Toán',
      durationMinutes: 15,
      totalQuestions: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [{ id: 'q1', index: 1, type: 'single', text: 'Q1', options: ['A', 'B'], correctAnswer: [0] }],
    };

    examView.init(exam, 'exam-view-container');
    const topbarSubmit = document.getElementById('btn-azota-topbar-submit');
    topbarSubmit?.click();

    expect(finishSpy).toHaveBeenCalledTimes(1);
  });

  it('QuestionStudio.triggerAiSolveForMissing sends newly prompted Gemini API key instead of empty string', async () => {
    localStorage.removeItem('omniquiz_gemini_api_key');
    vi.spyOn(window, 'prompt').mockReturnValue('AIzaTestPromptedKey123');
    vi.spyOn(window, 'alert').mockImplementation(() => {});

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '[{"qNum":1,"answer":"B","explanation":"ok"}]' }] } }],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const exam: Exam = {
      id: 'studio_ex',
      title: 'Studio',
      subject: 'Toán',
      durationMinutes: 15,
      totalQuestions: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      questions: [{ id: 'q1', index: 1, type: 'single', text: '1+1=?', options: ['1', '2'], correctAnswer: [] }],
    };

    // Populate studio questions directly
    (questionStudio as unknown as { currentQuestions: Question[] }).currentQuestions = exam.questions;
    await questionStudio.triggerAiSolveForMissing();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchMock.mock.calls[0]?.[0] || '');
    expect(calledUrl).toContain('key=AIzaTestPromptedKey123');
    expect(exam.questions[0]?.correctAnswer).toEqual([1]);

    vi.unstubAllGlobals();
  });

  it('hardens .gitignore, vercel.json, nginx.conf, and GitHub Pages deploy workflow', () => {
    const root = resolve(__dirname, '../..');
    const gitignore = readFileSync(resolve(root, '.gitignore'), 'utf8');
    expect(gitignore).toContain('.env');
    expect(gitignore).toContain('.env.*');
    expect(gitignore).toContain('*.key');

    const vercel = readFileSync(resolve(root, 'vercel.json'), 'utf8');
    expect(vercel).toContain('Referrer-Policy');
    expect(vercel).toContain('Permissions-Policy');
    expect(vercel).toContain('Strict-Transport-Security');
    expect(vercel).toContain('registerSW');

    const nginx = readFileSync(resolve(root, 'nginx.conf'), 'utf8');
    expect(nginx).toContain('location = /sw.js');
    expect(nginx).toContain('no-cache, no-store, must-revalidate');
    expect(nginx).toContain('Referrer-Policy');

    const deployYml = readFileSync(resolve(root, '.github/workflows/deploy.yml'), 'utf8');
    expect(deployYml).toContain('npm run build');
    expect(deployYml).toContain("path: './dist'");
  });
});
