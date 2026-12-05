/**
 * tests/unit/phase2-security-grading.test.ts
 * Verifies Phase 2: Shuffled-option decoding, GDPT 2018 3-part weighted scoring,
 * server deadline clock offset, and hardened supabase/schema.sql policies/RPCs.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  decodeShuffledOptionIndices,
  scoreGdpt2018Question,
  computeServerDeadlineRemainingSec,
} from '../../src/features/exam-engine/gdpt-scoring';
import type { Question } from '../../src/shared/types';

describe('Phase 2: Server Grading & Security Verification', () => {
  it('decodes shuffled option indices back to original indices accurately', () => {
    // Original options [0, 1, 2, 3] shuffled to [2, 0, 3, 1]
    // Candidate picks displayed option index 1 (which is original index 0)
    const decoded = decodeShuffledOptionIndices([1], [2, 0, 3, 1]);
    expect(decoded).toEqual([0]);
  });

  it('grades GDPT 2018 Part I (Multiple Choice), Part II (True/False 0.1/0.25/0.5/1.0), and Part III (Short Answer)', () => {
    const q1: Question = {
      id: 'q1',
      index: 1,
      type: 'multiple_choice',
      text: '1 + 1 = ?',
      options: ['1', '2', '3', '4'],
      correctAnswer: [1],
      points: 0.25,
    };
    expect(scoreGdpt2018Question(q1, [0], [1, 0, 2, 3]).earnedPoints).toBe(0.25);
    expect(scoreGdpt2018Question(q1, [1], [1, 0, 2, 3]).earnedPoints).toBe(0);

    const q2: Question = {
      id: 'q2',
      index: 2,
      type: 'true_false_group',
      text: 'Đúng/Sai 4 ý',
      options: [],
      correctAnswer: [],
      points: 1.0,
      subItems: [
        { id: 'a', text: 'Ý a', isCorrect: true },
        { id: 'b', text: 'Ý b', isCorrect: false },
        { id: 'c', text: 'Ý c', isCorrect: true },
        { id: 'd', text: 'Ý d', isCorrect: false },
      ],
    };
    expect(scoreGdpt2018Question(q2, { a: true, b: true, c: false, d: true }).earnedPoints).toBe(0.1);
    expect(scoreGdpt2018Question(q2, { a: true, b: false, c: false, d: true }).earnedPoints).toBe(0.25);
    expect(scoreGdpt2018Question(q2, { a: true, b: false, c: true, d: true }).earnedPoints).toBe(0.5);
    expect(scoreGdpt2018Question(q2, { a: true, b: false, c: true, d: false }).earnedPoints).toBe(1.0);

    const q3: Question = {
      id: 'q3',
      index: 3,
      type: 'short_answer',
      text: 'Tính giá trị:',
      options: [],
      correctAnswer: [],
      shortAnswerKey: '12.5',
      points: 0.5,
    };
    expect(scoreGdpt2018Question(q3, '12,5').earnedPoints).toBe(0.5);
    expect(scoreGdpt2018Question(q3, '12.50').isFullyCorrect).toBe(false);
    expect(scoreGdpt2018Question(q3, '12.5').earnedPoints).toBe(0.5);
  });

  it('computes remaining seconds using server clock offset (prevents client clock tampering)', () => {
    const serverNow = '2026-12-05T10:00:00.000Z';
    const deadline = '2026-12-05T10:45:00.000Z';
    // Even if client clock is skewed backward by 1 hour, server offset keeps remaining at 2700s
    const skewedClientNow = Date.parse('2026-12-05T09:00:00.000Z');
    const remaining = computeServerDeadlineRemainingSec(deadline, serverNow, skewedClientNow);
    expect(remaining).toBe(2700);
  });

  it('hardens supabase/schema.sql against client tampering and answer leakage', () => {
    const schemaPath = resolve(__dirname, '../../supabase/schema.sql');
    const sql = readFileSync(schemaPath, 'utf8');

    expect(sql).not.toContain('WITH CHECK (true)');
    expect(sql).toContain('guard_profile_sensitive_columns');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.exam_sessions');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.proctor_logs');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.start_exam');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.save_exam_draft');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.log_proctor_event');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.submit_exam');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.force_submit_session');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_submission_detail');
    expect(sql).toContain('SET search_path = public, extensions');
    expect(sql).toContain('WITH (security_invoker = true)');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.internal_grade_session');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.internal_build_shuffled_options');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.submission_reviews');
    expect(sql).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE public.exam_sessions, public.proctor_logs');
    expect(sql).toContain('fk_exams_class_id');
  });
});
