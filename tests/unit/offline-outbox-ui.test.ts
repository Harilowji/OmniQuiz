/**
 * @vitest-environment jsdom
 * tests/unit/offline-outbox-ui.test.ts
 * Verifies Task 2: Idempotent Offline Outbox (attempt.id key + in-flight dedupe lock),
 * online auto-drain, non-destructive retry, ExamStateMachine double-submit & disqualify guard,
 * and WCAG-accessible responsive Sync/Retry UI banner in results-modal.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OfflineSyncQueue, type AttemptSyncStatus } from '../../src/shared/db/offline-queue';
import { localDB, omniQuizDb, type PendingSyncItem } from '../../src/shared/db/dexie-db';
import { supabaseSync } from '../../src/shared/db/supabase';
import { ExamStateMachine } from '../../src/features/exam-engine/exam-state-machine';
import { renderSyncStatusBanner, showResultsModal } from '../../src/app/results-modal';
import type { Exam, ExamAnalyticsReport, ExamAttempt } from '../../src/shared/types';

function makeAttempt(overrides: Partial<ExamAttempt> = {}): ExamAttempt {
  return {
    id: 'attempt_outbox_1',
    examId: 'exam_101',
    examTitle: 'Đề Hóa học 12',
    mode: 'exam',
    startedAt: Date.now() - 120_000,
    submittedAt: Date.now(),
    timeRemainingSeconds: 600,
    totalDurationSeconds: 1800,
    answers: { 0: [1] },
    flaggedQuestions: [],
    eliminatedOptions: {},
    violations: [],
    isCompleted: true,
    score: 100,
    totalScore: 100,
    accuracy: 100,
    timeSpentPerQuestion: { 0: 15 },
    ...overrides,
  };
}

function makeExam(overrides: Partial<Exam> = {}): Exam {
  return {
    id: 'exam_101',
    title: 'Đề Hóa học 12',
    subject: 'Hóa học',
    durationMinutes: 15,
    totalQuestions: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questions: [
      {
        id: 'q1',
        index: 1,
        text: 'pH của nước tinh khiết ở 25°C là?',
        type: 'single',
        options: ['5', '7', '9', '14'],
        correctAnswer: [1],
      },
    ],
    ...overrides,
  };
}

function createMockOutboxStore() {
  const store = new Map<string, PendingSyncItem>();

  vi.spyOn(omniQuizDb, 'enqueuePendingSync').mockImplementation(
    async (type, payload, idempotencyKey) => {
      const id =
        idempotencyKey ||
        (type === 'attempt' && payload && typeof payload.id === 'string'
          ? payload.id
          : `sync_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      const existing = store.get(id);
      store.set(id, {
        id,
        type,
        payload,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        retries: existing?.retries ?? 0,
        status: existing?.status ?? 'pending',
        lastError: existing?.lastError,
      });
      return id;
    }
  );
  vi.spyOn(omniQuizDb, 'getPendingSyncQueue').mockImplementation(async () =>
    Array.from(store.values()).sort((a, b) => a.createdAt - b.createdAt)
  );
  vi.spyOn(omniQuizDb, 'removePendingSync').mockImplementation(async (id) => {
    store.delete(id);
  });
  vi.spyOn(omniQuizDb, 'updatePendingSyncItem').mockImplementation(async (item) => {
    store.set(item.id, { ...item, updatedAt: Date.now() });
  });

  return store;
}

describe('Task 2: Offline-First Idempotent Outbox', () => {
  let queue: OfflineSyncQueue;
  let store: Map<string, PendingSyncItem>;

  beforeEach(() => {
    store = createMockOutboxStore();
    queue = new OfflineSyncQueue();
    Object.defineProperty(window.navigator, 'onLine', {
      value: true,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    queue.destroy();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('deduplicates concurrent submits and window.online drain for the same attempt.id via in-flight lock', async () => {
    let resolveSync!: (v: { ok: boolean }) => void;
    const syncSpy = vi.spyOn(supabaseSync, 'syncAttemptToCloud').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSync = resolve;
        })
    );
    vi.spyOn(supabaseSync, 'isConnected').mockReturnValue(true);

    const attempt = makeAttempt({ id: 'attempt_dedupe_99' });
    queue.init();

    // Trigger 3 overlapping sync attempts + an online drain event simultaneously
    const p1 = queue.syncAttemptWithOutbox(attempt);
    const p2 = queue.syncAttemptWithOutbox(attempt);
    const p3 = queue.drainQueue();
    window.dispatchEvent(new Event('online'));

    // Wait until the single in-flight cloud sync request has been issued
    await vi.waitFor(() => {
      expect(syncSpy).toHaveBeenCalledTimes(1);
    });
    expect(store.size).toBe(1);
    expect(store.has('attempt_dedupe_99')).toBe(true);

    resolveSync({ ok: true });
    const [s1, s2] = await Promise.all([p1, p2, p3]);

    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(s1.state).toBe('synced');
    expect(s2.state).toBe('synced');
    expect(store.size).toBe(0);
  });

  it('saves safely offline when navigator.onLine is false and drains automatically on window.online', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      value: false,
      writable: true,
      configurable: true,
    });
    const syncSpy = vi.spyOn(supabaseSync, 'syncAttemptToCloud').mockResolvedValue({ ok: true });
    vi.spyOn(supabaseSync, 'isConnected').mockReturnValue(true);

    const events: AttemptSyncStatus[] = [];
    queue.subscribeStatus((st) => events.push(st));
    queue.init();

    const attempt = makeAttempt({ id: 'attempt_offline_42' });
    const status = await queue.syncAttemptWithOutbox(attempt);

    expect(status.state).toBe('offline_saved');
    expect(syncSpy).not.toHaveBeenCalled();
    expect(store.has('attempt_offline_42')).toBe(true);

    // Network comes back online
    Object.defineProperty(window.navigator, 'onLine', {
      value: true,
      writable: true,
      configurable: true,
    });
    window.dispatchEvent(new Event('online'));

    await vi.waitFor(() => {
      expect(syncSpy).toHaveBeenCalledTimes(1);
      expect(store.size).toBe(0);
    });

    expect(queue.getAttemptStatus('attempt_offline_42')?.state).toBe('synced');
    expect(events.some((e) => e.state === 'offline_saved')).toBe(true);
    expect(events.some((e) => e.state === 'synced')).toBe(true);
  });

  it('never silently drops failed attempts, isolates per-item throws, and succeeds on manual retryAttempt()', async () => {
    vi.spyOn(supabaseSync, 'isConnected').mockReturnValue(true);
    const syncSpy = vi
      .spyOn(supabaseSync, 'syncAttemptToCloud')
      .mockRejectedValueOnce(new Error('503 Gateway Timeout'))
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });

    const a1 = makeAttempt({ id: 'attempt_fail_1' });
    const a2 = makeAttempt({ id: 'attempt_ok_2' });

    await omniQuizDb.enqueuePendingSync('attempt', a1, a1.id);
    await omniQuizDb.enqueuePendingSync('attempt', a2, a2.id);

    // Drain should isolate a1's throw and STILL sync a2!
    await queue.drainQueue();

    expect(syncSpy).toHaveBeenCalledTimes(2);
    expect(store.has('attempt_ok_2')).toBe(false);
    expect(store.has('attempt_fail_1')).toBe(true);
    expect(store.get('attempt_fail_1')?.status).toBe('failed');
    expect(store.get('attempt_fail_1')?.retries).toBe(1);
    expect(store.get('attempt_fail_1')?.lastError).toContain('503 Gateway Timeout');

    // Manual retry succeeds and clears outbox
    const retried = await queue.retryAttempt('attempt_fail_1');
    expect(retried?.state).toBe('synced');
    expect(store.size).toBe(0);
  });
});

describe('Task 2: ExamStateMachine Concurrent Submit & Disqualify Persistence', () => {
  let fsm: ExamStateMachine;

  beforeEach(() => {
    createMockOutboxStore();
    vi.spyOn(localDB, 'saveActiveSession').mockResolvedValue(undefined);
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_1');
    fsm = new ExamStateMachine();
  });

  afterEach(() => {
    fsm.reset();
    vi.restoreAllMocks();
  });

  it('coalesces double submit() calls so saveAttempt, sync, and onExamSubmitted fire strictly once', async () => {
    let releaseSave!: (v: string) => void;
    const saveSpy = vi.spyOn(localDB, 'saveAttempt').mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseSave = resolve;
        })
    );
    const syncSpy = vi.spyOn(supabaseSync, 'syncAttemptToCloud').mockResolvedValue({ ok: true });
    const onExamSubmitted = vi.fn();

    await fsm.startSession(makeExam(), 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted,
    });

    fsm.selectAnswer(0, 1);

    // Fire 3 concurrent submits (e.g. double-click + timer tick)
    const p1 = fsm.submit();
    const p2 = fsm.submit();
    const p3 = fsm.submit();

    releaseSave('attempt_1');
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(onExamSubmitted).toHaveBeenCalledTimes(1);
    expect(r1?.id).toBe(r2?.id);
    expect(r2?.id).toBe(r3?.id);

    // Subsequent submit after SUBMITTED returns existing attempt without re-firing callbacks
    const r4 = await fsm.submit();
    expect(r4?.id).toBe(r1?.id);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(onExamSubmitted).toHaveBeenCalledTimes(1);
  });

  it('persists disqualified attempt via saveAttempt so F5 cannot resurrect active session', async () => {
    const saveSpy = vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_dq');
    const syncSpy = vi.spyOn(supabaseSync, 'syncAttemptToCloud').mockResolvedValue({ ok: true });
    const onExamSubmitted = vi.fn();

    await fsm.startSession(makeExam(), 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted,
    });

    fsm.disqualify();
    // Second disqualify is a no-op
    fsm.disqualify();

    await vi.waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(syncSpy).toHaveBeenCalledTimes(1);
    });
    expect(fsm.getState()).toBe('DISQUALIFIED');
    expect(onExamSubmitted).toHaveBeenCalledTimes(1);
  });
});

describe('Task 2: Results Modal Sync/Retry UI (ui-ux-pro-max)', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="modal-overlay" id="summary-modal" style="display: none;">
        <div class="modal-content">
          <div id="modal-anime-rank-badge"></div>
          <div id="modal-score">0</div>
          <div id="modal-correct">0</div>
          <div id="modal-incorrect">0</div>
          <div id="modal-unattempted">0</div>
          <div id="modal-pacing">--</div>
          <div id="modal-sync-status" class="sync-status-banner" role="status" aria-live="polite"></div>
          <div class="modal-actions"></div>
        </div>
      </div>
    `;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders syncing, synced, offline_saved, and error states with accessible Retry action', () => {
    const retrySpy = vi.fn();

    renderSyncStatusBanner(
      { attemptId: 'a1', state: 'syncing', pendingCount: 1, updatedAt: Date.now() },
      retrySpy
    );
    const el = document.getElementById('modal-sync-status')!;
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(el.dataset.syncState).toBe('syncing');
    expect(el.textContent).toContain('Đang đồng bộ');

    renderSyncStatusBanner(
      { attemptId: 'a1', state: 'offline_saved', pendingCount: 1, updatedAt: Date.now() },
      retrySpy
    );
    expect(el.getAttribute('aria-busy')).toBe('false');
    expect(el.dataset.syncState).toBe('offline_saved');
    expect(el.textContent).toContain('Đã lưu an toàn trên máy');
    const offlineRetryBtn = el.querySelector<HTMLButtonElement>('#btn-retry-cloud-sync');
    expect(offlineRetryBtn).not.toBeNull();
    offlineRetryBtn?.click();
    expect(retrySpy).toHaveBeenCalledTimes(1);

    renderSyncStatusBanner(
      {
        attemptId: 'a1',
        state: 'error',
        pendingCount: 2,
        lastError: 'Network timeout',
        updatedAt: Date.now(),
      },
      retrySpy
    );
    expect(el.dataset.syncState).toBe('error');
    expect(el.textContent).toContain('Đồng bộ lỗi');
    expect(el.textContent).toContain('Network timeout');
    const errorRetryBtn = el.querySelector<HTMLButtonElement>('#btn-retry-cloud-sync');
    expect(errorRetryBtn).not.toBeNull();
    errorRetryBtn?.click();
    expect(retrySpy).toHaveBeenCalledTimes(2);

    renderSyncStatusBanner(
      { attemptId: 'a1', state: 'synced', pendingCount: 0, updatedAt: Date.now() },
      retrySpy
    );
    expect(el.dataset.syncState).toBe('synced');
    expect(el.querySelector('#btn-retry-cloud-sync')).toBeNull();
  });

  it('displays results modal cleanly with initial sync status option', () => {
    const report: ExamAnalyticsReport = {
      attemptId: 'a1',
      examTitle: 'Test',
      totalQuestions: 10,
      correctCount: 8,
      wrongCount: 2,
      unansweredCount: 0,
      scorePercentage: 80,
      totalTimeSpentSeconds: 300,
      averageTimePerQuestion: 30,
      subjectRadar: [],
      timeDistribution: [],
      violations: [],
      recommendations: [],
    };
    showResultsModal(report, {
      syncStatus: { attemptId: 'a1', state: 'offline_saved', pendingCount: 1, updatedAt: Date.now() },
      onRetrySync: vi.fn(),
    });
    const modal = document.getElementById('summary-modal')!;
    const syncEl = document.getElementById('modal-sync-status')!;
    expect(modal.style.display).toBe('flex');
    expect(syncEl.dataset.syncState).toBe('offline_saved');
  });

  it('enforces responsive desktop (1440x900) and mobile (390x844) rules without overflow in CSS & HTML', () => {
    const css = readFileSync(resolve(__dirname, '../../css/components.css'), 'utf8');
    const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');

    expect(html).toContain('id="modal-sync-status"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    // Inline fixed 2-col style removed so mobile stacks cleanly
    expect(html).not.toContain('class="analytics-charts-grid" style="display: grid; grid-template-columns: 1fr 1fr;');

    expect(css).toContain('.sync-status-banner');
    expect(css).toContain('min-height: 44px;');
    expect(css).toContain('overflow-wrap: anywhere;');
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('max-width: calc(100vw - 24px);');
    expect(css).toContain('grid-template-columns: 1fr;');
    expect(css).toContain('flex-direction: column;');
  });

  it('completes end-to-end exam -> F5 checkpoint recovery -> offline submit -> online auto-sync flow', async () => {
    const store = createMockOutboxStore();
    const outbox = new OfflineSyncQueue();
    vi.spyOn(supabaseSync, 'isConnected').mockReturnValue(true);
    const syncSpy = vi.spyOn(supabaseSync, 'syncAttemptToCloud').mockResolvedValue({ ok: true });

    let savedSession: { attempt: ExamAttempt; exam: Exam } | null = null;
    vi.spyOn(localDB, 'saveActiveSession').mockImplementation(async (attempt, exam) => {
      savedSession = { attempt: structuredClone(attempt), exam };
    });
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_recovered');

    // 1. Candidate starts exam and answers Q1
    const fsm1 = new ExamStateMachine();
    const exam = makeExam();
    await fsm1.startSession(exam, 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });
    fsm1.selectAnswer(0, 1);
    await vi.waitFor(() => expect(savedSession).not.toBeNull());
    fsm1.reset();

    // 2. Simulate F5 reload + network offline during submit
    Object.defineProperty(window.navigator, 'onLine', {
      value: false,
      writable: true,
      configurable: true,
    });
    outbox.init();

    const fsm2 = new ExamStateMachine();
    const onExamSubmitted = vi.fn();
    await fsm2.startSession(
      savedSession!.exam,
      'exam',
      {
        onStateChange: vi.fn(),
        onTimerTick: vi.fn(),
        onAnswerChange: vi.fn(),
        onAutoSaved: vi.fn(),
        onExamSubmitted,
      },
      savedSession!.attempt
    );

    expect(fsm2.getAttempt()?.answers[0]).toEqual([1]);

    const submitted = await fsm2.submit();
    expect(submitted?.score).toBe(100);
    expect(onExamSubmitted).toHaveBeenCalledTimes(1);

    // Explicitly verify Outbox holds attempt safely offline and auto-syncs on network restore
    const statusOffline = await outbox.syncAttemptWithOutbox(submitted!);
    expect(statusOffline.state).toBe('offline_saved');
    renderSyncStatusBanner(statusOffline);
    expect(document.getElementById('modal-sync-status')?.dataset.syncState).toBe('offline_saved');

    Object.defineProperty(window.navigator, 'onLine', {
      value: true,
      writable: true,
      configurable: true,
    });
    window.dispatchEvent(new Event('online'));

    await vi.waitFor(() => {
      expect(syncSpy).toHaveBeenCalledTimes(1);
      expect(store.size).toBe(0);
    });

    outbox.destroy();
    fsm2.reset();
  });
});
