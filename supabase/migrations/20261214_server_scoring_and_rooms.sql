-- ============================================================================
-- OmniQuiz PRO - Migration 20261214: Server-Side Scoring (submit_attempt RPC),
-- Strict exam_attempts & room_sessions RLS, and Submission Hardening
-- 100% Idempotent (Safe to re-run in Supabase SQL Editor on live production)
-- Preserves full compatibility with existing submissions & submission_reviews.
-- ============================================================================

-- 1. Harden existing submissions table against duplicate session grading
CREATE UNIQUE INDEX IF NOT EXISTS uq_submissions_session_id
    ON public.submissions(session_id)
    WHERE session_id IS NOT NULL;

-- 2. Harden internal_grade_session: gate exp_earned when results are hidden &
--    prevent fallthrough double-grading for finalized sessions without submission rows.
CREATE OR REPLACE FUNCTION public.internal_grade_session(
    p_session_id UUID,
    p_answers JSONB,
    p_target_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_session RECORD;
    v_exam RECORD;
    v_effective_answers JSONB;
    v_total_questions INTEGER := 0;
    v_correct_count INTEGER := 0;
    v_earned_points NUMERIC(8,3) := 0;
    v_max_points NUMERIC(8,3) := 0;
    v_score NUMERIC(5,2) := 0;
    v_accuracy NUMERIC(5,1) := 0;
    v_exp_earned INTEGER := 0;
    v_rank_tier TEXT := 'D';
    v_q RECORD;
    v_user_ans_json JSONB;
    v_decoded_indices INTEGER[];
    v_opt_perm JSONB;
    v_perm_idx INTEGER;
    v_orig_idx INTEGER;
    v_correct_key JSONB;
    v_key_indices INTEGER[];
    v_q_max_points NUMERIC(5,2);
    v_q_earned NUMERIC(6,3);
    v_sub_matches INTEGER;
    v_user_text TEXT;
    v_key_text TEXT;
    v_review_details JSONB := '[]'::jsonb;
    v_submission_id UUID;
    v_time_spent INTEGER := 0;
    v_can_show_result BOOLEAN := false;
    v_can_show_answer BOOLEAN := false;
    v_is_teacher BOOLEAN := false;
    v_new_level INTEGER := 1;
    v_new_streak INTEGER := 1;
    v_existing_review JSONB := '[]'::jsonb;
BEGIN
    SELECT * INTO v_session FROM public.exam_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exam session not found';
    END IF;

    SELECT * INTO v_exam FROM public.exams WHERE id = v_session.exam_id;

    v_is_teacher := (auth.uid() IS NOT NULL AND auth.uid() = v_exam.creator_id);
    v_can_show_result := v_is_teacher
        OR v_exam.show_result_mode = 'immediate'
        OR (v_exam.show_result_mode = 'after_end' AND v_exam.end_at IS NOT NULL AND NOW() >= v_exam.end_at);

    v_can_show_answer := v_is_teacher
        OR v_exam.mode = 'practice'
        OR v_exam.show_answer_mode = 'immediate'
        OR (v_exam.show_answer_mode = 'after_end' AND v_exam.end_at IS NOT NULL AND NOW() >= v_exam.end_at);

    -- Strict idempotent return if session is no longer in_progress
    IF v_session.status <> 'in_progress' THEN
        SELECT id, score, total_questions, correct_count, time_spent_seconds, tab_switches, exp_awarded, rank_tier
        INTO v_q
        FROM public.submissions
        WHERE session_id = p_session_id
        ORDER BY submitted_at DESC
        LIMIT 1;
        IF FOUND THEN
            SELECT COALESCE(sr.review_details, '[]'::jsonb) INTO v_existing_review
            FROM public.submission_reviews sr
            WHERE sr.submission_id = v_q.id;

            RETURN jsonb_build_object(
                'submission_id', v_q.id,
                'session_id', p_session_id,
                'exam_id', v_session.exam_id,
                'status', v_session.status,
                'score', CASE WHEN v_can_show_result THEN v_q.score ELSE NULL END,
                'score100', CASE WHEN v_can_show_result THEN ROUND(v_q.score * 10.0, 1) ELSE NULL END,
                'total_questions', v_q.total_questions,
                'correct_count', CASE WHEN v_can_show_result THEN v_q.correct_count ELSE NULL END,
                'time_spent_seconds', v_q.time_spent_seconds,
                'tab_switches', v_q.tab_switches,
                'exp_earned', CASE WHEN v_can_show_result THEN v_q.exp_awarded ELSE NULL END,
                'rank_tier', CASE WHEN v_can_show_result THEN v_q.rank_tier ELSE NULL END,
                'review_details', CASE WHEN v_can_show_answer THEN COALESCE(v_existing_review, '[]'::jsonb) ELSE '[]'::jsonb END
            );
        END IF;
        RAISE EXCEPTION 'Exam session already finalized without a submission record';
    END IF;

    -- Enforce server deadline: if past deadline + 30s grace or p_answers IS NULL, use locked draft_answers
    IF NOW() > v_session.deadline_at + INTERVAL '30 seconds' OR p_answers IS NULL THEN
        v_effective_answers := COALESCE(v_session.draft_answers, '{}'::jsonb);
    ELSE
        v_effective_answers := p_answers;
    END IF;

    v_time_spent := GREATEST(0, EXTRACT(EPOCH FROM (LEAST(NOW(), v_session.deadline_at) - v_session.started_at))::INTEGER);

    FOR v_q IN
        SELECT
            q.id,
            q.order_index,
            q.question_type,
            COALESCE(q.points,
                CASE
                    WHEN q.question_type = 'true_false_group' THEN 1.00
                    WHEN q.question_type = 'short_answer' THEN 0.50
                    ELSE 0.25
                END
            ) AS points,
            COALESCE(k.correct_answer,
                CASE WHEN lk.correct_option IS NOT NULL THEN to_jsonb(lk.correct_option) ELSE '[]'::jsonb END
            ) AS correct_answer,
            COALESCE(k.explanation, q.explanation) AS explanation
        FROM public.questions q
        LEFT JOIN public.question_secret_keys k ON k.question_id = q.id
        LEFT JOIN public.question_keys lk ON lk.question_id = q.id
        WHERE q.exam_id = v_session.exam_id
        ORDER BY q.order_index ASC
    LOOP
        v_total_questions := v_total_questions + 1;
        v_q_max_points := GREATEST(0.01, v_q.points);
        v_max_points := v_max_points + v_q_max_points;
        v_q_earned := 0;

        v_user_ans_json := COALESCE(
            v_effective_answers->(v_q.id::TEXT),
            v_effective_answers->(v_q.order_index::TEXT)
        );
        v_correct_key := v_q.correct_answer;

        IF v_q.question_type = 'true_false_group' THEN
            v_sub_matches := 0;
            IF v_user_ans_json IS NOT NULL AND jsonb_typeof(v_user_ans_json) = 'object' THEN
                IF (v_user_ans_json->>'a') IS NOT NULL AND (v_user_ans_json->>'a' = v_correct_key->>'a') THEN v_sub_matches := v_sub_matches + 1; END IF;
                IF (v_user_ans_json->>'b') IS NOT NULL AND (v_user_ans_json->>'b' = v_correct_key->>'b') THEN v_sub_matches := v_sub_matches + 1; END IF;
                IF (v_user_ans_json->>'c') IS NOT NULL AND (v_user_ans_json->>'c' = v_correct_key->>'c') THEN v_sub_matches := v_sub_matches + 1; END IF;
                IF (v_user_ans_json->>'d') IS NOT NULL AND (v_user_ans_json->>'d' = v_correct_key->>'d') THEN v_sub_matches := v_sub_matches + 1; END IF;
            END IF;
            IF v_sub_matches = 1 THEN v_q_earned := ROUND(v_q_max_points * 0.10, 3);
            ELSIF v_sub_matches = 2 THEN v_q_earned := ROUND(v_q_max_points * 0.25, 3);
            ELSIF v_sub_matches = 3 THEN v_q_earned := ROUND(v_q_max_points * 0.50, 3);
            ELSIF v_sub_matches = 4 THEN v_q_earned := v_q_max_points; v_correct_count := v_correct_count + 1;
            END IF;

        ELSIF v_q.question_type = 'short_answer' THEN
            v_user_text := LOWER(TRIM(REGEXP_REPLACE(COALESCE(v_user_ans_json #>> '{}', ''), ',', '.', 'g')));
            v_key_text := LOWER(TRIM(REGEXP_REPLACE(COALESCE(v_correct_key #>> '{}', ''), ',', '.', 'g')));
            v_user_text := REGEXP_REPLACE(v_user_text, '\.0+$', '');
            v_key_text := REGEXP_REPLACE(v_key_text, '\.0+$', '');
            IF v_user_text <> '' AND v_user_text = v_key_text THEN
                v_q_earned := v_q_max_points;
                v_correct_count := v_correct_count + 1;
            END IF;

        ELSE
            v_opt_perm := COALESCE(v_session.option_orders->(v_q.id::TEXT), '[]'::jsonb);
            v_decoded_indices := '{}';
            IF v_user_ans_json IS NOT NULL AND jsonb_typeof(v_user_ans_json) = 'array' THEN
                FOR v_perm_idx IN 0..(jsonb_array_length(v_user_ans_json) - 1) LOOP
                    v_orig_idx := (v_user_ans_json->>v_perm_idx)::INTEGER;
                    IF jsonb_array_length(v_opt_perm) > v_orig_idx AND v_orig_idx >= 0 THEN
                        v_decoded_indices := array_append(v_decoded_indices, (v_opt_perm->>v_orig_idx)::INTEGER);
                    ELSE
                        v_decoded_indices := array_append(v_decoded_indices, v_orig_idx);
                    END IF;
                END LOOP;
            END IF;

            SELECT COALESCE(array_agg(x ORDER BY x), '{}') INTO v_decoded_indices FROM unnest(v_decoded_indices) AS x;

            IF jsonb_typeof(v_correct_key) = 'array' THEN
                SELECT COALESCE(array_agg((val #>> '{}')::INTEGER ORDER BY (val #>> '{}')::INTEGER), '{}')
                INTO v_key_indices
                FROM jsonb_array_elements(v_correct_key) AS val;
                IF array_length(v_decoded_indices, 1) > 0 AND v_decoded_indices = v_key_indices THEN
                    v_q_earned := v_q_max_points;
                    v_correct_count := v_correct_count + 1;
                END IF;
            ELSE
                v_key_text := UPPER(TRIM(COALESCE(v_correct_key #>> '{}', '')));
                IF array_length(v_decoded_indices, 1) = 1 AND CHR(65 + v_decoded_indices[1]) = v_key_text THEN
                    v_q_earned := v_q_max_points;
                    v_correct_count := v_correct_count + 1;
                END IF;
            END IF;
        END IF;

        v_earned_points := v_earned_points + v_q_earned;

        v_review_details := v_review_details || jsonb_build_object(
            'question_id', v_q.id,
            'order_index', v_q.order_index,
            'question_type', v_q.question_type,
            'points_max', v_q_max_points,
            'points_awarded', v_q_earned,
            'option_order', COALESCE(v_session.option_orders->(v_q.id::TEXT), '[]'::jsonb),
            'user_answer', v_user_ans_json,
            'decoded_user_answer', CASE WHEN v_q.question_type = 'multiple_choice' THEN to_jsonb(COALESCE(v_decoded_indices, '{}')) ELSE v_user_ans_json END,
            'correct_answer', v_correct_key,
            'explanation', v_q.explanation
        );
    END LOOP;

    IF v_max_points > 0 THEN
        v_score := ROUND((v_earned_points / v_max_points) * 10.0, 2);
    END IF;
    IF v_total_questions > 0 THEN
        v_accuracy := ROUND((v_correct_count::NUMERIC / v_total_questions::NUMERIC) * 100.0, 1);
    END IF;

    IF v_score >= 9.0 THEN v_rank_tier := 'S';
    ELSIF v_score >= 8.0 THEN v_rank_tier := 'A';
    ELSIF v_score >= 6.5 THEN v_rank_tier := 'B';
    ELSIF v_score >= 5.0 THEN v_rank_tier := 'C';
    ELSE v_rank_tier := 'D';
    END IF;

    v_exp_earned := (v_correct_count * 20)
        + (CASE WHEN v_session.tab_switches = 0 THEN 50 ELSE 0 END)
        + (CASE WHEN v_rank_tier = 'S' THEN 100 ELSE 0 END);

    UPDATE public.exam_sessions
    SET
        status = p_target_status,
        draft_answers = v_effective_answers,
        submitted_at = NOW(),
        updated_at = NOW()
    WHERE id = p_session_id;

    INSERT INTO public.submissions (
        session_id, exam_id, user_id, candidate_name, candidate_sbd,
        answers, score, total_questions, correct_count, time_spent_seconds,
        tab_switches, exp_awarded, rank_tier
    ) VALUES (
        p_session_id, v_session.exam_id, v_session.user_id, v_session.candidate_name, v_session.candidate_sbd,
        v_effective_answers, v_score, v_total_questions, v_correct_count, v_time_spent,
        v_session.tab_switches, v_exp_earned, v_rank_tier
    ) RETURNING id INTO v_submission_id;

    INSERT INTO public.submission_reviews (submission_id, exam_id, review_details)
    VALUES (v_submission_id, v_session.exam_id, v_review_details)
    ON CONFLICT (submission_id) DO UPDATE SET review_details = EXCLUDED.review_details;

    IF v_session.user_id IS NOT NULL THEN
        PERFORM set_config('app.bypass_profile_guard', 'true', true);
        UPDATE public.profiles
        SET
            exp = profiles.exp + v_exp_earned,
            level = GREATEST(1, FLOOR((profiles.exp + v_exp_earned) / 150) + 1),
            total_answered = profiles.total_answered + v_total_questions,
            total_correct = profiles.total_correct + v_correct_count,
            rank_tier = CASE
                WHEN (profiles.exp + v_exp_earned) >= 5000 THEN 'S'
                WHEN (profiles.exp + v_exp_earned) >= 2500 THEN 'A'
                WHEN (profiles.exp + v_exp_earned) >= 1000 THEN 'B'
                WHEN (profiles.exp + v_exp_earned) >= 300 THEN 'C'
                ELSE 'D'
            END,
            streak_days = CASE
                WHEN profiles.last_active_date = CURRENT_DATE THEN profiles.streak_days
                WHEN profiles.last_active_date = CURRENT_DATE - INTERVAL '1 day' THEN profiles.streak_days + 1
                ELSE 1
            END,
            last_active_date = CURRENT_DATE,
            updated_at = NOW()
        WHERE profiles.id = v_session.user_id
        RETURNING level, streak_days INTO v_new_level, v_new_streak;
    END IF;

    RETURN jsonb_build_object(
        'submission_id', v_submission_id,
        'session_id', p_session_id,
        'exam_id', v_session.exam_id,
        'status', p_target_status,
        'score', CASE WHEN v_can_show_result THEN v_score ELSE NULL END,
        'score100', CASE WHEN v_can_show_result THEN ROUND(v_score * 10.0, 1) ELSE NULL END,
        'total_questions', v_total_questions,
        'correct_count', CASE WHEN v_can_show_result THEN v_correct_count ELSE NULL END,
        'accuracy', CASE WHEN v_can_show_result THEN v_accuracy ELSE NULL END,
        'rank_tier', CASE WHEN v_can_show_result THEN v_rank_tier ELSE NULL END,
        'exp_earned', CASE WHEN v_can_show_result THEN v_exp_earned ELSE NULL END,
        'new_level', v_new_level,
        'streak_days', v_new_streak,
        'time_spent_seconds', v_time_spent,
        'tab_switches', v_session.tab_switches,
        'review_details', CASE WHEN v_can_show_answer THEN v_review_details ELSE '[]'::jsonb END
    );
END;
$$;

-- 3. Fix force_submit_session TOCTOU race by delegating locked draft_answers read inside internal_grade_session
CREATE OR REPLACE FUNCTION public.force_submit_session(
    p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_session RECORD;
    v_exam RECORD;
BEGIN
    SELECT * INTO v_session FROM public.exam_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exam session not found';
    END IF;
    SELECT * INTO v_exam FROM public.exams WHERE id = v_session.exam_id;
    IF auth.uid() IS NULL OR auth.uid() <> v_exam.creator_id THEN
        RAISE EXCEPTION 'Only the exam creator can force-submit a session';
    END IF;
    RETURN public.internal_grade_session(p_session_id, NULL, 'force_submitted');
END;
$$;

REVOKE ALL ON FUNCTION public.internal_grade_session(UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;

-- 4. EXAM_ATTEMPTS TABLE (Idempotent, RLS-locked, Server-Scored via submit_attempt RPC)
CREATE TABLE IF NOT EXISTS public.exam_attempts (
    id TEXT PRIMARY KEY,
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    exam_id TEXT NOT NULL,
    exam_title TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'exam' CHECK (mode IN ('exam', 'practice', 'flashcard', 'boss_raid')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    submitted_at TIMESTAMPTZ,
    answers JSONB NOT NULL DEFAULT '{}'::jsonb,
    true_false_answers JSONB NOT NULL DEFAULT '{}'::jsonb,
    short_answers JSONB NOT NULL DEFAULT '{}'::jsonb,
    score NUMERIC(6,2) NOT NULL DEFAULT 0,
    total_score NUMERIC(6,2) NOT NULL DEFAULT 100,
    accuracy NUMERIC(5,2) NOT NULL DEFAULT 0,
    violations_count INTEGER NOT NULL DEFAULT 0 CHECK (violations_count >= 0),
    violations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    time_spent_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    scored_by_server BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS true_false_answers JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS short_answers JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS violations_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS scored_by_server BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.exam_attempts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_exam_attempts_user_id ON public.exam_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_id ON public.exam_attempts(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_submitted_at ON public.exam_attempts(submitted_at DESC);

ALTER TABLE public.exam_attempts ENABLE ROW LEVEL SECURITY;

-- Drop any overly permissive legacy client write policies on exam_attempts
DROP POLICY IF EXISTS "Anyone can insert exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Users can insert their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Users can update their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Users can upsert their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Students can view their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Exam creators can view attempts for their exams" ON public.exam_attempts;

-- Read-only policies for students (own attempts) and teachers (their exams); ALL writes must use submit_attempt RPC
CREATE POLICY "Students can view their own exam attempts"
ON public.exam_attempts FOR SELECT
USING (user_id IS NOT NULL AND user_id = auth.uid());

CREATE POLICY "Exam creators can view attempts for their exams"
ON public.exam_attempts FOR SELECT
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id::TEXT = exam_attempts.exam_id
      AND e.creator_id = auth.uid()
));

-- Defense-in-depth trigger preventing client/non-RPC score & violation tampering on UPDATE
CREATE OR REPLACE FUNCTION public.guard_exam_attempts_immutable_score()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF current_setting('app.bypass_attempt_guard', true) = 'true' THEN
        RETURN NEW;
    END IF;

    NEW.user_id := OLD.user_id;
    NEW.score := OLD.score;
    NEW.total_score := OLD.total_score;
    NEW.accuracy := OLD.accuracy;
    NEW.violations_count := OLD.violations_count;
    NEW.scored_by_server := OLD.scored_by_server;
    NEW.submitted_at := OLD.submitted_at;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_exam_attempts_immutable_score ON public.exam_attempts;
CREATE TRIGGER trg_guard_exam_attempts_immutable_score
    BEFORE UPDATE ON public.exam_attempts
    FOR EACH ROW EXECUTE FUNCTION public.guard_exam_attempts_immutable_score();

-- 5. RPC: submit_attempt (Authoritative Server-Side Scoring + Idempotent by attempt.id)
CREATE OR REPLACE FUNCTION public.submit_attempt(
    p_attempt_id TEXT,
    p_exam_id TEXT,
    p_exam_title TEXT DEFAULT '',
    p_mode TEXT DEFAULT 'exam',
    p_started_at TIMESTAMPTZ DEFAULT NOW(),
    p_submitted_at TIMESTAMPTZ DEFAULT NOW(),
    p_answers JSONB DEFAULT '{}'::jsonb,
    p_true_false_answers JSONB DEFAULT '{}'::jsonb,
    p_short_answers JSONB DEFAULT '{}'::jsonb,
    p_violations JSONB DEFAULT '[]'::jsonb,
    p_time_spent_json JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_existing RECORD;
    v_exam_uuid UUID := NULL;
    v_exam_exists BOOLEAN := false;
    v_safe_mode TEXT;
    v_answers JSONB := COALESCE(p_answers, '{}'::jsonb);
    v_tf_answers JSONB := COALESCE(p_true_false_answers, '{}'::jsonb);
    v_short_answers JSONB := COALESCE(p_short_answers, '{}'::jsonb);
    v_violations JSONB := CASE WHEN jsonb_typeof(p_violations) = 'array' THEN p_violations ELSE '[]'::jsonb END;
    v_time_spent JSONB := CASE WHEN jsonb_typeof(p_time_spent_json) = 'object' THEN p_time_spent_json ELSE '{}'::jsonb END;
    v_client_violations INTEGER := 0;
    v_server_violations INTEGER := 0;
    v_violations_count INTEGER := 0;
    v_total_questions INTEGER := 0;
    v_correct_count INTEGER := 0;
    v_earned_points NUMERIC(10,3) := 0;
    v_max_points NUMERIC(10,3) := 0;
    v_score NUMERIC(6,2) := 0;
    v_accuracy NUMERIC(5,2) := 0;
    v_scored_by_server BOOLEAN := false;
    v_q RECORD;
    v_idx INTEGER := 0;
    v_user_ans JSONB;
    v_correct_key JSONB;
    v_q_max_points NUMERIC(6,2);
    v_q_earned NUMERIC(8,3);
    v_sub_matches INTEGER;
    v_user_text TEXT;
    v_key_text TEXT;
    v_user_indices INTEGER[];
    v_key_indices INTEGER[];
BEGIN
    IF p_attempt_id IS NULL OR LENGTH(TRIM(p_attempt_id)) = 0 THEN
        RAISE EXCEPTION 'Invalid attempt_id';
    END IF;
    IF p_exam_id IS NULL OR LENGTH(TRIM(p_exam_id)) = 0 THEN
        RAISE EXCEPTION 'Invalid exam_id';
    END IF;

    v_safe_mode := CASE
        WHEN p_mode IN ('exam', 'practice', 'flashcard', 'boss_raid') THEN p_mode
        ELSE 'exam'
    END;

    -- Idempotency & immutability lock: if attempt already exists, never allow client overwrite
    SELECT * INTO v_existing FROM public.exam_attempts WHERE id = p_attempt_id FOR UPDATE;
    IF FOUND THEN
        IF v_existing.user_id IS NOT NULL AND v_uid IS DISTINCT FROM v_existing.user_id THEN
            RAISE EXCEPTION 'Unauthorized attempt access' USING ERRCODE = '42501';
        END IF;

        RETURN jsonb_build_object(
            'ok', true,
            'idempotent', true,
            'attempt_id', v_existing.id,
            'score', v_existing.score,
            'total_score', v_existing.total_score,
            'accuracy', v_existing.accuracy,
            'violations_count', v_existing.violations_count,
            'scored_by_server', v_existing.scored_by_server
        );
    END IF;

    -- Count validated violation objects (never trusting an arbitrary client integer)
    SELECT COUNT(*) INTO v_client_violations
    FROM jsonb_array_elements(v_violations) AS elem
    WHERE jsonb_typeof(elem) = 'object';

    -- If p_exam_id is a cloud UUID present in public.exams, grade strictly on the server
    IF p_exam_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_exam_uuid := p_exam_id::UUID;
        SELECT EXISTS (SELECT 1 FROM public.exams WHERE id = v_exam_uuid) INTO v_exam_exists;
    END IF;

    IF v_exam_exists THEN
        FOR v_q IN
            SELECT
                q.id,
                q.order_index,
                q.question_type,
                COALESCE(q.points,
                    CASE
                        WHEN q.question_type = 'true_false_group' THEN 1.00
                        WHEN q.question_type = 'short_answer' THEN 0.50
                        ELSE 0.25
                    END
                ) AS points,
                COALESCE(k.correct_answer,
                    CASE WHEN lk.correct_option IS NOT NULL THEN to_jsonb(lk.correct_option) ELSE '[]'::jsonb END
                ) AS correct_answer
            FROM public.questions q
            LEFT JOIN public.question_secret_keys k ON k.question_id = q.id
            LEFT JOIN public.question_keys lk ON lk.question_id = q.id
            WHERE q.exam_id = v_exam_uuid
            ORDER BY q.order_index ASC
        LOOP
            v_total_questions := v_total_questions + 1;
            v_q_max_points := GREATEST(0.01, v_q.points);
            v_max_points := v_max_points + v_q_max_points;
            v_q_earned := 0;
            v_correct_key := v_q.correct_answer;

            IF v_q.question_type = 'true_false_group' THEN
                v_user_ans := COALESCE(
                    v_tf_answers->(v_q.id::TEXT),
                    v_tf_answers->(v_idx::TEXT),
                    v_answers->(v_q.id::TEXT)
                );
                v_sub_matches := 0;
                IF v_user_ans IS NOT NULL AND jsonb_typeof(v_user_ans) = 'object' THEN
                    IF (v_user_ans->>'a') IS NOT NULL AND (v_user_ans->>'a' = v_correct_key->>'a') THEN v_sub_matches := v_sub_matches + 1; END IF;
                    IF (v_user_ans->>'b') IS NOT NULL AND (v_user_ans->>'b' = v_correct_key->>'b') THEN v_sub_matches := v_sub_matches + 1; END IF;
                    IF (v_user_ans->>'c') IS NOT NULL AND (v_user_ans->>'c' = v_correct_key->>'c') THEN v_sub_matches := v_sub_matches + 1; END IF;
                    IF (v_user_ans->>'d') IS NOT NULL AND (v_user_ans->>'d' = v_correct_key->>'d') THEN v_sub_matches := v_sub_matches + 1; END IF;
                END IF;
                IF v_sub_matches = 1 THEN v_q_earned := ROUND(v_q_max_points * 0.10, 3);
                ELSIF v_sub_matches = 2 THEN v_q_earned := ROUND(v_q_max_points * 0.25, 3);
                ELSIF v_sub_matches = 3 THEN v_q_earned := ROUND(v_q_max_points * 0.50, 3);
                ELSIF v_sub_matches = 4 THEN v_q_earned := v_q_max_points; v_correct_count := v_correct_count + 1;
                END IF;

            ELSIF v_q.question_type = 'short_answer' THEN
                v_user_ans := COALESCE(
                    v_short_answers->(v_q.id::TEXT),
                    v_short_answers->(v_idx::TEXT),
                    v_answers->(v_q.id::TEXT)
                );
                v_user_text := LOWER(TRIM(REGEXP_REPLACE(COALESCE(v_user_ans #>> '{}', ''), ',', '.', 'g')));
                v_key_text := LOWER(TRIM(REGEXP_REPLACE(COALESCE(v_correct_key #>> '{}', ''), ',', '.', 'g')));
                v_user_text := REGEXP_REPLACE(v_user_text, '\.0+$', '');
                v_key_text := REGEXP_REPLACE(v_key_text, '\.0+$', '');
                IF v_user_text <> '' AND v_user_text = v_key_text THEN
                    v_q_earned := v_q_max_points;
                    v_correct_count := v_correct_count + 1;
                END IF;

            ELSE
                v_user_ans := COALESCE(
                    v_answers->(v_q.id::TEXT),
                    v_answers->(v_idx::TEXT),
                    v_answers->(v_q.order_index::TEXT)
                );
                v_user_indices := '{}';
                IF v_user_ans IS NOT NULL AND jsonb_typeof(v_user_ans) = 'array' THEN
                    SELECT COALESCE(array_agg(DISTINCT (val #>> '{}')::INTEGER ORDER BY (val #>> '{}')::INTEGER), '{}')
                    INTO v_user_indices
                    FROM jsonb_array_elements(v_user_ans) AS val
                    WHERE (val #>> '{}') ~ '^-?\d+$';
                END IF;

                IF jsonb_typeof(v_correct_key) = 'array' THEN
                    SELECT COALESCE(array_agg(DISTINCT (val #>> '{}')::INTEGER ORDER BY (val #>> '{}')::INTEGER), '{}')
                    INTO v_key_indices
                    FROM jsonb_array_elements(v_correct_key) AS val
                    WHERE (val #>> '{}') ~ '^-?\d+$';
                    IF array_length(v_user_indices, 1) > 0 AND v_user_indices = v_key_indices THEN
                        v_q_earned := v_q_max_points;
                        v_correct_count := v_correct_count + 1;
                    END IF;
                ELSE
                    v_key_text := UPPER(TRIM(COALESCE(v_correct_key #>> '{}', '')));
                    IF array_length(v_user_indices, 1) = 1 AND CHR(65 + v_user_indices[1]) = v_key_text THEN
                        v_q_earned := v_q_max_points;
                        v_correct_count := v_correct_count + 1;
                    END IF;
                END IF;
            END IF;

            v_earned_points := v_earned_points + v_q_earned;
            v_idx := v_idx + 1;
        END LOOP;

        IF v_total_questions > 0 AND v_max_points > 0 THEN
            v_score := ROUND((v_earned_points / v_max_points) * 100.0, 2);
            v_accuracy := ROUND((v_correct_count::NUMERIC / v_total_questions::NUMERIC) * 100.0, 2);
            v_scored_by_server := true;
        END IF;

        -- Merge server-authoritative proctor violations if an exam_session exists for this user/exam
        IF v_uid IS NOT NULL THEN
            SELECT COALESCE(MAX(es.tab_switches), 0) INTO v_server_violations
            FROM public.exam_sessions es
            WHERE es.exam_id = v_exam_uuid AND es.user_id = v_uid;
        END IF;
    END IF;

    v_violations_count := GREATEST(v_client_violations, v_server_violations);

    PERFORM set_config('app.bypass_attempt_guard', 'true', true);

    INSERT INTO public.exam_attempts (
        id,
        user_id,
        exam_id,
        exam_title,
        mode,
        started_at,
        submitted_at,
        answers,
        true_false_answers,
        short_answers,
        score,
        total_score,
        accuracy,
        violations_count,
        violations_json,
        time_spent_json,
        scored_by_server,
        updated_at
    ) VALUES (
        p_attempt_id,
        v_uid,
        p_exam_id,
        COALESCE(p_exam_title, ''),
        v_safe_mode,
        COALESCE(p_started_at, NOW()),
        COALESCE(p_submitted_at, NOW()),
        v_answers,
        v_tf_answers,
        v_short_answers,
        v_score,
        100,
        v_accuracy,
        v_violations_count,
        v_violations,
        v_time_spent,
        v_scored_by_server,
        NOW()
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN jsonb_build_object(
        'ok', true,
        'idempotent', false,
        'attempt_id', p_attempt_id,
        'score', v_score,
        'total_score', 100,
        'accuracy', v_accuracy,
        'violations_count', v_violations_count,
        'scored_by_server', v_scored_by_server
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_attempt(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, JSONB, JSONB, JSONB, JSONB, JSONB) TO anon, authenticated;

-- 6. ROOM_SESSIONS TABLE (Authoritative Host Identity Registry for Realtime Rooms)
CREATE TABLE IF NOT EXISTS public.room_sessions (
    pin VARCHAR(6) PRIMARY KEY CHECK (pin ~ '^\d{6}$'),
    host_id TEXT NOT NULL,
    host_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    host_name TEXT NOT NULL DEFAULT '',
    exam_id TEXT,
    exam_title TEXT,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'in_progress', 'finished')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_room_sessions_host_user ON public.room_sessions(host_user_id);

ALTER TABLE public.room_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Participants can verify room host_id" ON public.room_sessions;
CREATE POLICY "Participants can verify room host_id"
ON public.room_sessions FOR SELECT
USING (true);

DROP POLICY IF EXISTS "Authenticated hosts can create rooms" ON public.room_sessions;
CREATE POLICY "Authenticated hosts can create rooms"
ON public.room_sessions FOR INSERT
WITH CHECK (
    auth.role() = 'authenticated'
    AND host_user_id = auth.uid()
    AND host_id = auth.uid()::TEXT
);

DROP POLICY IF EXISTS "Hosts can update their own rooms" ON public.room_sessions;
CREATE POLICY "Hosts can update their own rooms"
ON public.room_sessions FOR UPDATE
USING (host_user_id = auth.uid())
WITH CHECK (host_user_id = auth.uid() AND host_id = auth.uid()::TEXT);

DROP POLICY IF EXISTS "Hosts can delete their own rooms" ON public.room_sessions;
CREATE POLICY "Hosts can delete their own rooms"
ON public.room_sessions FOR DELETE
USING (host_user_id = auth.uid());
