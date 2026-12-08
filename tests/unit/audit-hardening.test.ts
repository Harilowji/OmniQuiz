import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ExamStateMachine } from '../../src/features/exam-engine/exam-state-machine';
import { localDB } from '../../src/shared/db/dexie-db';
import {
  SupabaseSyncService,
  supabaseSync,
  isAllowedSupabaseUrl,
  isValidRoomPin,
} from '../../src/shared/db/supabase';
import type { Exam, ExamAttempt, RoomParticipant } from '../../src/shared/types';

function makeExam(overrides: Partial<Exam> = {}): Exam {
  return {
    id: 'exam_A',
    title: 'Audit Hardening Exam',
    subject: 'Toán',
    durationMinutes: 10,
    totalQuestions: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questions: [
      {
        id: 'q1',
        index: 1,
        text: '1 + 1 = ?',
        type: 'single',
        options: ['1', '2', '3', '4'],
        correctAnswer: [1],
      },
      {
        id: 'q2',
        index: 2,
        text: '2 + 2 = ?',
        type: 'single',
        options: ['3', '4', '5', '6'],
        correctAnswer: [1],
      },
    ],
    ...overrides,
  };
}

function makeAttempt(overrides: Partial<ExamAttempt> = {}): ExamAttempt {
  return {
    id: 'attempt_1',
    examId: 'exam_A',
    examTitle: 'Audit Hardening Exam',
    mode: 'exam',
    startedAt: Date.now() - 60_000,
    timeRemainingSeconds: 300,
    totalDurationSeconds: 600,
    answers: { 0: [1] },
    flaggedQuestions: [],
    eliminatedOptions: {},
    violations: [],
    isCompleted: false,
    timeSpentPerQuestion: {},
    ...overrides,
  };
}

describe('ExamStateMachine Hardening', () => {
  let fsm: ExamStateMachine;

  beforeEach(() => {
    vi.spyOn(localDB, 'saveActiveSession').mockResolvedValue(undefined as unknown as string);
    vi.spyOn(localDB, 'saveAttempt').mockResolvedValue('attempt_1');
    vi.spyOn(supabaseSync, 'syncAttemptToCloud').mockResolvedValue({ ok: true });
    fsm = new ExamStateMachine();
  });

  afterEach(() => {
    fsm.reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('rejects NaN and negative durationMinutes in startSession', async () => {
    const callbacks = {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    };

    await expect(
      fsm.startSession(makeExam({ durationMinutes: Number.NaN }), 'exam', callbacks)
    ).rejects.toThrow(/Invalid exam durationMinutes/);

    await expect(
      fsm.startSession(makeExam({ durationMinutes: -5 }), 'exam', callbacks)
    ).rejects.toThrow(/Invalid exam durationMinutes/);
  });

  it('ignores recoveredAttempt if examId does not match current exam', async () => {
    const exam = makeExam({ id: 'exam_B' });
    const foreignAttempt = makeAttempt({ examId: 'exam_A', answers: { 0: [1] } });

    await fsm.startSession(
      exam,
      'exam',
      {
        onStateChange: vi.fn(),
        onTimerTick: vi.fn(),
        onAnswerChange: vi.fn(),
        onAutoSaved: vi.fn(),
        onExamSubmitted: vi.fn(),
      },
      foreignAttempt
    );

    const attempt = fsm.getAttempt();
    expect(fsm.getState()).toBe('RUNNING');
    expect(attempt?.examId).toBe('exam_B');
    expect(attempt?.answers).toEqual({});
  });

  it('auto-submits instead of entering RUNNING when recoveredAttempt has timeRemainingSeconds <= 0', async () => {
    const exam = makeExam({ id: 'exam_A' });
    const expiredAttempt = makeAttempt({
      examId: 'exam_A',
      timeRemainingSeconds: 0,
      totalDurationSeconds: 600,
      answers: { 0: [1], 1: [1] },
    });

    const onStateChange = vi.fn();
    const onExamSubmitted = vi.fn();

    await fsm.startSession(
      exam,
      'exam',
      {
        onStateChange,
        onTimerTick: vi.fn(),
        onAnswerChange: vi.fn(),
        onAutoSaved: vi.fn(),
        onExamSubmitted,
      },
      expiredAttempt
    );

    expect(fsm.getState()).toBe('SUBMITTED');
    expect(onStateChange).not.toHaveBeenCalledWith('RUNNING');
    expect(onExamSubmitted).toHaveBeenCalledTimes(1);
    expect(onExamSubmitted.mock.calls[0]?.[0]?.score).toBe(100);
  });

  it('returns a deep clone from getAttempt() via structuredClone', async () => {
    await fsm.startSession(makeExam(), 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange: vi.fn(),
      onAutoSaved: vi.fn(),
      onExamSubmitted: vi.fn(),
    });

    fsm.selectAnswer(0, 1);
    const snapshot = fsm.getAttempt()!;
    snapshot.answers[0] = [3];
    snapshot.flaggedQuestions.push(99);

    const fresh = fsm.getAttempt()!;
    expect(fresh.answers[0]).toEqual([1]);
    expect(fresh.flaggedQuestions).toEqual([]);
  });

  it('blocks selectAnswer when wall-clock time has already expired and triggers submit', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-08T10:00:00Z').getTime();
    vi.setSystemTime(baseTime);

    const onAnswerChange = vi.fn();
    const onExamSubmitted = vi.fn();

    await fsm.startSession(makeExam({ durationMinutes: 1 }), 'exam', {
      onStateChange: vi.fn(),
      onTimerTick: vi.fn(),
      onAnswerChange,
      onAutoSaved: vi.fn(),
      onExamSubmitted,
    });

    // Jump system clock past the 60s wall-clock deadline without advancing intervals
    vi.setSystemTime(baseTime + 65_000);
    fsm.selectAnswer(0, 1);

    // Let async submit microtasks flush
    await Promise.resolve();
    await Promise.resolve();

    expect(onAnswerChange).not.toHaveBeenCalled();
    expect(fsm.getState()).toBe('SUBMITTED');
  });
});

describe('SupabaseSyncService Hardening', () => {
  it('validates Supabase URLs and room PINs strictly', () => {
    expect(isAllowedSupabaseUrl('https://abcxyz.supabase.co', true)).toBe(true);
    expect(isAllowedSupabaseUrl('https://evil.example.com', true)).toBe(false);
    expect(isAllowedSupabaseUrl('http://localhost:54321', true)).toBe(false);
    expect(isAllowedSupabaseUrl('http://localhost:54321', false)).toBe(true);
    expect(isAllowedSupabaseUrl('javascript:alert(1)', false)).toBe(false);

    expect(isValidRoomPin('123456')).toBe(true);
    expect(isValidRoomPin('12345')).toBe(false);
    expect(isValidRoomPin('12345a')).toBe(false);
    expect(isValidRoomPin('1234567')).toBe(false);
  });

  it('guards missing violations in syncAttemptToCloud and returns structured { ok, error }', async () => {
    const service = new SupabaseSyncService();
    const upsertMock = vi.fn().mockResolvedValue({ error: null });
    (service as unknown as { client: unknown }).client = {
      from: vi.fn(() => ({ upsert: upsertMock })),
    };

    const attemptWithoutViolations = makeAttempt();
    delete (attemptWithoutViolations as unknown as Record<string, unknown>).violations;

    const okRes = await service.syncAttemptToCloud(attemptWithoutViolations);
    expect(okRes).toEqual({ ok: true });
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({ violations_count: 0 })
    );

    upsertMock.mockResolvedValueOnce({ error: { message: 'RLS denied' } });
    const errRes = await service.syncAttemptToCloud(attemptWithoutViolations);
    expect(errRes).toEqual({ ok: false, error: 'RLS denied' });
  });

  it('fetchCloudQuizzes uses explicit columns, applies limit, and separates error from empty list', async () => {
    const service = new SupabaseSyncService();
    const limitMock = vi.fn().mockResolvedValue({ data: [], error: null });
    const orderMock = vi.fn(() => ({ limit: limitMock }));
    const eqMock = vi.fn(() => ({ order: orderMock }));
    const selectMock = vi.fn(() => ({ eq: eqMock }));
    (service as unknown as { client: unknown }).client = {
      from: vi.fn(() => ({ select: selectMock })),
    };

    const emptyRes = await service.fetchCloudQuizzes(25);
    expect(selectMock).toHaveBeenCalledWith(
      'id, title, description, subject, duration_minutes, questions, created_at, updated_at'
    );
    expect(limitMock).toHaveBeenCalledWith(25);
    expect(emptyRes).toEqual({ quizzes: [], error: null });

    limitMock.mockResolvedValueOnce({ data: null, error: { message: 'Network timeout' } });
    const errRes = await service.fetchCloudQuizzes();
    expect(errRes).toEqual({ quizzes: [], error: 'Network timeout' });
  });

  it('joinRealtimeRoom rejects invalid PIN, uses auth.uid() presence key, and verifies host_id from DB', async () => {
    const service = new SupabaseSyncService();
    let broadcastHandler: ((event: { payload: unknown }) => Promise<void> | void) | null = null;
    const channelConfigSpy = vi.fn();

    const fakeChannel = {
      on: vi.fn((type: string, filter: { event: string }, cb: (event: { payload: unknown }) => void) => {
        if (type === 'broadcast' && filter.event === 'host_action') {
          broadcastHandler = cb;
        }
        return fakeChannel;
      }),
      subscribe: vi.fn(() => fakeChannel),
      unsubscribe: vi.fn(),
      track: vi.fn(),
      presenceState: vi.fn(() => ({})),
    };

    const maybeSingleMock = vi.fn();
    (service as unknown as { client: unknown; currentUserId: string | null }).client = {
      channel: vi.fn((_name: string, opts: unknown) => {
        channelConfigSpy(opts);
        return fakeChannel;
      }),
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: maybeSingleMock,
          })),
        })),
      })),
    };
    (service as unknown as { currentUserId: string | null }).currentUserId = 'auth-uid-999';

    const participant: RoomParticipant = {
      id: 'cand_local_1',
      name: 'Alice',
      joinedAt: Date.now(),
      progress: 0,
      currentQuestion: 0,
      submitted: false,
    };

    // Invalid PIN rejected
    expect(service.joinRealtimeRoom('abc', participant, vi.fn())).toBeNull();

    const onHostAction = vi.fn();
    const ch = service.joinRealtimeRoom('654321', participant, vi.fn(), onHostAction);
    expect(ch).not.toBeNull();
    expect(channelConfigSpy).toHaveBeenCalledWith({
      config: { presence: { key: 'auth-uid-999' } },
    });

    // Spoofed host_action blocked
    maybeSingleMock.mockResolvedValueOnce({ data: { host_id: 'real-host-1' }, error: null });
    await broadcastHandler?.({
      payload: { action: 'START_EXAM', data: {}, hostId: 'attacker-2' },
    });
    expect(onHostAction).not.toHaveBeenCalled();

    // Legitimate host_action allowed
    maybeSingleMock.mockResolvedValueOnce({ data: { host_id: 'real-host-1' }, error: null });
    await broadcastHandler?.({
      payload: { action: 'START_EXAM', data: { ok: true }, hostId: 'real-host-1' },
    });
    expect(onHostAction).toHaveBeenCalledWith('START_EXAM', { ok: true });
  });
});
