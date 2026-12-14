/**
 * tests/unit/server-scoring-rpc.test.ts
 * Verifies Task 1: Server-side submit_attempt RPC, RLS hardening, idempotent SQL migration,
 * and zero-downtime graceful fallback on PGRST202 / 42883.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { SupabaseSyncService, isRpcMissingError } from '../../src/shared/db/supabase';
import type { ExamAttempt } from '../../src/shared/types';

function makeAttempt(overrides: Partial<ExamAttempt> = {}): ExamAttempt {
  return {
    id: 'attempt_rpc_001',
    examId: '11111111-1111-4111-8111-111111111111',
    examTitle: 'Đề thi Toán THPT',
    mode: 'exam',
    startedAt: Date.parse('2026-12-14T10:00:00.000Z'),
    submittedAt: Date.parse('2026-12-14T10:20:00.000Z'),
    timeRemainingSeconds: 1200,
    totalDurationSeconds: 2700,
    answers: { 0: [1], 1: [2] },
    flaggedQuestions: [],
    eliminatedOptions: {},
    violations: [
      {
        id: 'v1',
        type: 'tab_blur',
        timestamp: Date.parse('2026-12-14T10:05:00.000Z'),
        detail: 'Switched tab',
        tier: 1,
      },
    ],
    isCompleted: true,
    score: 100, // Client-side value must NEVER be trusted by submit_attempt RPC
    totalScore: 100,
    accuracy: 100,
    timeSpentPerQuestion: { 0: 30, 1: 45 },
    ...overrides,
  };
}

describe('Task 1: Server-side submit_attempt RPC & RLS Hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ships an idempotent SQL migration and synced schema.sql hardening exam_attempts, room_sessions, and submit_attempt', () => {
    const migrationPath = resolve(
      __dirname,
      '../../supabase/migrations/20261214_server_scoring_and_rooms.sql'
    );
    const schemaPath = resolve(__dirname, '../../supabase/schema.sql');

    expect(existsSync(migrationPath)).toBe(true);
    const migrationSql = readFileSync(migrationPath, 'utf8');
    const schemaSql = readFileSync(schemaPath, 'utf8');

    for (const sql of [migrationSql, schemaSql]) {
      expect(sql).not.toContain('WITH CHECK (true)');
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.exam_attempts');
      expect(sql).toContain('ALTER TABLE public.exam_attempts ENABLE ROW LEVEL SECURITY');
      expect(sql).toContain('guard_exam_attempts_immutable_score');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.submit_attempt');
      expect(sql).toContain('SECURITY DEFINER');
      expect(sql).toContain('SET search_path = public, extensions');
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.room_sessions');
      expect(sql).toContain('ALTER TABLE public.room_sessions ENABLE ROW LEVEL SECURITY');
      expect(sql).toContain('uq_submissions_session_id');
      // Ensures exp_earned is gated when show_result_mode hides results
      expect(sql).toContain("'exp_earned', CASE WHEN v_can_show_result THEN");
      // Ensures force_submit_session delegates locked draft read to internal_grade_session
      expect(sql).toContain("internal_grade_session(p_session_id, NULL, 'force_submitted')");
      // Preserves existing submission_reviews vault compatibility
      expect(sql).toContain('submission_reviews');
    }
  });

  it('identifies PGRST202 and 42883 missing-function errors accurately', () => {
    expect(isRpcMissingError({ code: 'PGRST202', message: 'Not found' })).toBe(true);
    expect(isRpcMissingError({ code: '42883', message: 'function does not exist' })).toBe(true);
    expect(
      isRpcMissingError({
        code: 'PGRST000',
        message: 'Could not find the function public.submit_attempt in the schema cache',
      })
    ).toBe(true);
    expect(isRpcMissingError({ code: '42501', message: 'permission denied' })).toBe(false);
    expect(isRpcMissingError({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(isRpcMissingError(null)).toBe(false);
  });

  it('prefers submit_attempt RPC without passing client-authored score or accuracy', async () => {
    const service = new SupabaseSyncService();
    const rpcMock = vi.fn().mockResolvedValue({
      data: {
        ok: true,
        attempt_id: 'attempt_rpc_001',
        score: 75,
        total_score: 100,
        accuracy: 75,
        violations_count: 1,
        scored_by_server: true,
      },
      error: null,
    });
    const fromMock = vi.fn();

    (service as unknown as { client: unknown }).client = {
      rpc: rpcMock,
      from: fromMock,
    };

    const result = await service.syncAttemptToCloud(makeAttempt());

    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith(
      'submit_attempt',
      expect.objectContaining({
        p_attempt_id: 'attempt_rpc_001',
        p_exam_id: '11111111-1111-4111-8111-111111111111',
        p_answers: { 0: [1], 1: [2] },
      })
    );
    const rpcPayload = rpcMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(rpcPayload).not.toHaveProperty('p_score');
    expect(rpcPayload).not.toHaveProperty('p_accuracy');
    expect(rpcPayload).not.toHaveProperty('score');
    expect(fromMock).not.toHaveBeenCalled();

    expect(result).toEqual({
      ok: true,
      source: 'rpc',
      serverScore: 75,
      serverAccuracy: 75,
      serverViolationsCount: 1,
      scoredByServer: true,
    });
  });

  it('falls back gracefully to legacy exam_attempts.upsert on PGRST202/42883 and logs warning only once', async () => {
    const service = new SupabaseSyncService();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rpcMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function public.submit_attempt' },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: '42883', message: 'function public.submit_attempt does not exist' },
      });
    const upsertMock = vi.fn().mockResolvedValue({ error: null });

    (service as unknown as { client: unknown }).client = {
      rpc: rpcMock,
      from: vi.fn(() => ({ upsert: upsertMock })),
    };

    const res1 = await service.syncAttemptToCloud(makeAttempt({ id: 'a1' }));
    const res2 = await service.syncAttemptToCloud(makeAttempt({ id: 'a2' }));

    expect(res1).toEqual({ ok: true });
    expect(res2).toEqual({ ok: true });
    expect(upsertMock).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toContain('submit_attempt');
  });

  it('does NOT fall back to direct upsert when RPC returns a real auth/RLS/server error', async () => {
    const service = new SupabaseSyncService();
    const rpcMock = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'Unauthorized attempt access' },
    });
    const upsertMock = vi.fn();

    (service as unknown as { client: unknown }).client = {
      rpc: rpcMock,
      from: vi.fn(() => ({ upsert: upsertMock })),
    };

    const res = await service.syncAttemptToCloud(makeAttempt());

    expect(res).toEqual({ ok: false, error: 'Unauthorized attempt access' });
    expect(upsertMock).not.toHaveBeenCalled();
  });
});
