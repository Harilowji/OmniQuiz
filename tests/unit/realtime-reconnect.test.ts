/**
 * @vitest-environment jsdom
 * tests/unit/realtime-reconnect.test.ts
 * Verifies Task 3: Realtime channel cleanup (removeChannel + untrack + pagehide),
 * candidate session initialization, departed-participant pruning, F5 identity reuse
 * without duplicate presence or lost host_action authority, participant_progress sanitization,
 * idempotent submitScore, and ClassroomManager debounced/truthful proctoring.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SupabaseSyncService, supabaseSync } from '../../src/shared/db/supabase';
import { MultiplayerRoomService } from '../../src/features/multiplayer/room-service';
import { ClassroomManager } from '../../src/features/classroom/classroom-manager';
import type { Exam, RoomParticipant } from '../../src/shared/types';

function makeExam(): Exam {
  return {
    id: 'exam_rt_1',
    title: 'Đề Thi Live Realtime',
    subject: 'Toán',
    durationMinutes: 30,
    totalQuestions: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    questions: [
      {
        id: 'q1',
        index: 1,
        text: '2 + 2 = ?',
        type: 'single',
        options: ['3', '4', '5', '6'],
        correctAnswer: [1],
      },
    ],
  };
}

function createFakeChannel() {
  const handlers: Record<string, ((ev: any) => any)[]> = {};
  let subscribeCallback: ((status: string) => any) | null = null;
  let presenceSnapshot: Record<string, any[]> = {};

  const channel: any = {
    on: vi.fn((type: string, filter: { event: string }, cb: (ev: any) => any) => {
      const key = `${type}:${filter.event}`;
      handlers[key] = handlers[key] ?? [];
      handlers[key].push(cb);
      return channel;
    }),
    subscribe: vi.fn((cb?: (status: string) => any) => {
      subscribeCallback = cb ?? null;
      return channel;
    }),
    unsubscribe: vi.fn().mockResolvedValue('ok'),
    untrack: vi.fn().mockResolvedValue('ok'),
    track: vi.fn().mockResolvedValue('ok'),
    send: vi.fn().mockResolvedValue('ok'),
    presenceState: vi.fn(() => presenceSnapshot),
    // Helpers for test orchestration
    __triggerSubscribe: async (status: string) => {
      await subscribeCallback?.(status);
    },
    __triggerPresenceSync: (state: Record<string, any[]>) => {
      presenceSnapshot = state;
      for (const cb of handlers['presence:sync'] ?? []) cb({});
    },
    __triggerBroadcast: async (event: string, payload: unknown) => {
      for (const cb of handlers[`broadcast:${event}`] ?? []) {
        await cb({ payload });
      }
    },
  };
  return channel;
}

describe('Task 3: SupabaseSyncService Realtime Cleanup & Security', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('calls untrack, unsubscribe, and client.removeChannel when switching rooms or leaving', () => {
    const service = new SupabaseSyncService();
    const ch1 = createFakeChannel();
    const ch2 = createFakeChannel();
    const removeChannel = vi.fn();
    let callIdx = 0;

    (service as unknown as { client: unknown }).client = {
      channel: vi.fn(() => (callIdx++ === 0 ? ch1 : ch2)),
      removeChannel,
      from: vi.fn(() => ({
        select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn() })) })),
      })),
    };

    const p: RoomParticipant = {
      id: 'cand_1',
      name: 'Minh',
      joinedAt: Date.now(),
      progress: 0,
      currentQuestion: 0,
      submitted: false,
    };

    service.joinRealtimeRoom('111222', p, vi.fn());
    // Join second room -> must cleanly teardown ch1
    service.joinRealtimeRoom('333444', p, vi.fn());
    expect(ch1.untrack).toHaveBeenCalledTimes(1);
    expect(ch1.unsubscribe).toHaveBeenCalledTimes(1);
    expect(removeChannel).toHaveBeenCalledWith(ch1);

    // Leave second room -> must cleanly teardown ch2
    service.leaveRoom();
    expect(ch2.untrack).toHaveBeenCalledTimes(1);
    expect(ch2.unsubscribe).toHaveBeenCalledTimes(1);
    expect(removeChannel).toHaveBeenCalledWith(ch2);
  });

  it('re-tracks same presenceKey on reconnect SUBSCRIBED and rejects __proto__ / malformed participant_progress', async () => {
    const service = new SupabaseSyncService();
    const ch = createFakeChannel();
    (service as unknown as { client: unknown }).client = {
      channel: vi.fn(() => ch),
      removeChannel: vi.fn(),
    };
    (service as unknown as { currentUserId: string | null }).currentUserId = 'uid-stable-1';

    const onRoomUpdate = vi.fn();
    const participant: RoomParticipant = {
      id: 'cand_local',
      name: 'Lan',
      joinedAt: 1000,
      progress: 10,
      currentQuestion: 1,
      submitted: false,
    };

    service.joinRealtimeRoom('654321', participant, onRoomUpdate);

    // Initial subscribe & simulated reconnect subscribe both track identical id
    await ch.__triggerSubscribe('SUBSCRIBED');
    await ch.__triggerSubscribe('SUBSCRIBED');
    expect(ch.track).toHaveBeenCalledTimes(2);
    expect(ch.track).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: 'uid-stable-1' }));
    expect(ch.track).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: 'uid-stable-1' }));

    // Malformed / prototype-polluting broadcast payloads are dropped
    await ch.__triggerBroadcast('participant_progress', null);
    await ch.__triggerBroadcast('participant_progress', { id: '__proto__', progress: 100 });
    await ch.__triggerBroadcast('participant_progress', { id: 'constructor', progress: 100 });
    await ch.__triggerBroadcast('participant_progress', { id: '', progress: 50 });
    expect(onRoomUpdate).not.toHaveBeenCalled();

    // Valid broadcast payload is forwarded
    await ch.__triggerBroadcast('participant_progress', {
      id: 'cand_valid',
      name: 'Hoa',
      joinedAt: 1000,
      progress: 50,
      currentQuestion: 5,
      submitted: false,
    });
    expect(onRoomUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('Task 3: MultiplayerRoomService F5 Reconnect, Presence Pruning & Authority', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('returns false when PIN is invalid or realtime channel cannot connect, and initializes session for valid candidate join', async () => {
    const svc = new MultiplayerRoomService();
    vi.spyOn(supabaseSync, 'joinRealtimeRoom').mockReturnValue(null);

    const invalidOk = await svc.joinRoom('12345', 'An', {
      onParticipantListChange: vi.fn(),
      onExamStarted: vi.fn(),
      onLeaderboardUpdate: vi.fn(),
    });
    expect(invalidOk).toBe(false);

    let capturedOnUpdate: ((update: any) => void) | null = null;
    vi.spyOn(supabaseSync, 'joinRealtimeRoom').mockImplementation((_pin, _p, onUpdate) => {
      capturedOnUpdate = onUpdate;
      return createFakeChannel();
    });

    const onList = vi.fn();
    const onLb = vi.fn();
    const ok = await svc.joinRoom('888999', 'An', {
      onParticipantListChange: onList,
      onExamStarted: vi.fn(),
      onLeaderboardUpdate: onLb,
    });
    expect(ok).toBe(true);

    // Presence sync populates candidates and prunes departed ones on next snapshot
    capturedOnUpdate!({
      isPresenceSnapshot: true,
      participants: {
        p1: { id: 'p1', name: 'An', joinedAt: 1, progress: 20, currentQuestion: 1, submitted: false },
        p2: { id: 'p2', name: 'Bình', joinedAt: 2, progress: 40, currentQuestion: 2, submitted: false },
      },
    });
    expect(onList).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 'p1' }),
        expect.objectContaining({ id: 'p2' }),
      ])
    );

    // p2 disconnects -> presence snapshot only has p1 -> p2 MUST be pruned!
    capturedOnUpdate!({
      isPresenceSnapshot: true,
      participants: {
        p1: { id: 'p1', name: 'An', joinedAt: 1, progress: 20, currentQuestion: 1, submitted: false },
      },
    });
    const lastList = onList.mock.calls[onList.mock.calls.length - 1]?.[0] as RoomParticipant[];
    expect(lastList.map((x) => x.id)).toEqual(['p1']);
    svc.leaveRoom();
  });

  it('preserves participant identity across F5 reload (no duplicate presence) and keeps host authority', async () => {
    const trackedParticipants: RoomParticipant[] = [];
    vi.spyOn(supabaseSync, 'getCurrentUserId').mockReturnValue('teacher-auth-uid');
    vi.spyOn(supabaseSync, 'registerRoomSession').mockResolvedValue({ ok: true });
    vi.spyOn(supabaseSync, 'joinRealtimeRoom').mockImplementation((_pin, p) => {
      trackedParticipants.push({ ...p });
      return createFakeChannel();
    });
    const broadcastSpy = vi.spyOn(supabaseSync, 'broadcastHostAction').mockResolvedValue(undefined);
    const leaveSpy = vi.spyOn(supabaseSync, 'leaveRoom').mockImplementation(() => {});

    // Host creates room
    const host1 = new MultiplayerRoomService();
    const pin = await host1.createRoom('Thầy Nam', makeExam(), {
      onParticipantListChange: vi.fn(),
      onExamStarted: vi.fn(),
      onLeaderboardUpdate: vi.fn(),
    });

    // Simulate pagehide cleanup + F5 reload creating a fresh MultiplayerRoomService instance
    window.dispatchEvent(new Event('pagehide'));
    expect(leaveSpy).toHaveBeenCalled();

    const host2 = new MultiplayerRoomService();
    const reconnected = await host2.reconnectRoom(pin, makeExam(), {
      onParticipantListChange: vi.fn(),
      onExamStarted: vi.fn(),
      onLeaderboardUpdate: vi.fn(),
    });
    expect(reconnected).toBe(true);
    expect(trackedParticipants[0]?.id).toBe('teacher-auth-uid');
    expect(trackedParticipants[1]?.id).toBe('teacher-auth-uid');

    // Reconnected host retains host_action authority with identical hostId
    await host2.startExamForRoom(makeExam());
    expect(broadcastSpy).toHaveBeenCalledWith(
      pin,
      'START_EXAM',
      expect.objectContaining({ exam: expect.any(Object) }),
      'teacher-auth-uid'
    );
    host2.leaveRoom();
  });

  it('makes submitScore idempotent and excludes host by hostId rather than display name substring', async () => {
    vi.spyOn(supabaseSync, 'getCurrentUserId').mockReturnValue('host-uid-1');
    vi.spyOn(supabaseSync, 'registerRoomSession').mockResolvedValue({ ok: true });
    let capturedOnUpdate: ((update: any) => void) | null = null;
    vi.spyOn(supabaseSync, 'joinRealtimeRoom').mockImplementation((_pin, _p, onUpdate) => {
      capturedOnUpdate = onUpdate;
      return createFakeChannel();
    });
    const progressSpy = vi.spyOn(supabaseSync, 'broadcastProgress').mockResolvedValue(undefined);

    const svc = new MultiplayerRoomService();
    await svc.createRoom('Cô Hoa', makeExam(), {
      onParticipantListChange: vi.fn(),
      onExamStarted: vi.fn(),
      onLeaderboardUpdate: vi.fn(),
    });

    // Student with "(Giáo viên / Host)" in display name must NOT be excluded from leaderboard
    capturedOnUpdate!({
      isPresenceSnapshot: true,
      participants: {
        'host-uid-1': {
          id: 'host-uid-1',
          name: 'Cô Hoa (Giáo viên / Host)',
          joinedAt: 1,
          progress: 0,
          currentQuestion: 0,
          submitted: false,
        },
        'student-2': {
          id: 'student-2',
          name: 'Bạn (Giáo viên / Host) Fan',
          joinedAt: 2,
          progress: 100,
          currentQuestion: 1,
          score: 95,
          submitted: true,
          submittedAt: 2000,
        },
      },
    });

    const ranked = svc.getRankedLeaderboard();
    expect(ranked.map((r) => r.id)).toEqual(['student-2']);

    // Idempotent submitScore prevents second overwrite/regression
    await svc.submitScore(90);
    await svc.submitScore(40);
    expect(progressSpy).toHaveBeenCalledTimes(1);
    expect(progressSpy).toHaveBeenCalledWith(expect.objectContaining({ score: 90, submitted: true }));
    svc.leaveRoom();
  });
});

describe('Task 3: ClassroomManager Channel Cleanup & Truthful Force Submit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns false and does not mark student submitted when forceSubmitSession RPC fails', async () => {
    const cm = new ClassroomManager();
    vi.spyOn(supabaseSync, 'forceSubmitSession').mockResolvedValue({
      success: false,
      error: 'Only the exam creator can force-submit a session',
    });

    (cm as unknown as { studentsMap: Map<string, any> }).studentsMap.set('stu_1', {
      studentId: 'stu_1',
      sessionId: 'sess_1',
      studentName: 'Học sinh A',
      currentQuestion: 3,
      answeredCount: 2,
      totalQuestions: 10,
      tabSwitches: 1,
      status: 'warning',
      lastActive: Date.now(),
    });

    const ok = await cm.forceSubmitStudent('stu_1', 'sess_1');
    expect(ok).toBe(false);
    expect((cm as unknown as { studentsMap: Map<string, any> }).studentsMap.get('stu_1').status).toBe(
      'warning'
    );
  });

  it('calls client.removeChannel on ClassroomManager.leaveRoom()', () => {
    const cm = new ClassroomManager();
    const fakeCh = createFakeChannel();
    const removeChannel = vi.fn();
    vi.spyOn(supabaseSync, 'getClient').mockReturnValue({
      channel: vi.fn(() => fakeCh),
      removeChannel,
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({ data: null }),
          })),
        })),
      })),
    } as any);

    cm.joinAsStudent('456789', {
      studentId: 'stu_9',
      studentName: 'Học sinh B',
      totalQuestions: 10,
    });
    cm.leaveRoom();

    expect(fakeCh.unsubscribe).toHaveBeenCalledTimes(1);
    expect(removeChannel).toHaveBeenCalledWith(fakeCh);
  });
});
