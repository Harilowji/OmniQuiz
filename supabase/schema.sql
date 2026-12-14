-- ============================================================================
-- OmniQuiz PRO - Enterprise Supabase PostgreSQL Architecture (Azota Pro Edition)
-- Idempotent Schema: RLS Hardening, Server-Side Shuffle & Session State,
-- GDPT 2018 Weighted 3-Part Scoring, Proctoring Audit Logs, and 5 Secured RPCs.
-- ============================================================================

-- 0. ENABLE REQUIRED EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. PROFILES TABLE (Linked with auth.users + Sensitive Column Guard)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    username TEXT UNIQUE NOT NULL,
    avatar_url TEXT DEFAULT 'assets/avatars/default.png',
    role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher', 'admin')),
    exp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    streak_days INTEGER NOT NULL DEFAULT 1,
    last_active_date DATE DEFAULT CURRENT_DATE,
    total_answered INTEGER NOT NULL DEFAULT 0,
    total_correct INTEGER NOT NULL DEFAULT 0,
    rank_tier TEXT NOT NULL DEFAULT 'D' CHECK (rank_tier IN ('S', 'A', 'B', 'C', 'D')),
    unlocked_themes TEXT[] DEFAULT ARRAY['academic', 'playful'],
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);
CREATE INDEX IF NOT EXISTS idx_profiles_exp ON public.profiles(exp DESC);

CREATE OR REPLACE VIEW public.user_profiles
WITH (security_invoker = true) AS
SELECT * FROM public.profiles;

CREATE OR REPLACE FUNCTION public.guard_profile_sensitive_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_is_admin BOOLEAN := false;
BEGIN
    IF current_setting('app.bypass_profile_guard', true) = 'true' THEN
        RETURN NEW;
    END IF;

    IF auth.uid() IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = auth.uid() AND p.role = 'admin'
        ) INTO v_is_admin;
    END IF;

    IF v_is_admin THEN
        RETURN NEW;
    END IF;

    -- Prevent privilege/RPG tampering by regular users
    NEW.role := OLD.role;
    NEW.exp := OLD.exp;
    NEW.level := OLD.level;
    NEW.rank_tier := OLD.rank_tier;
    NEW.total_answered := OLD.total_answered;
    NEW.total_correct := OLD.total_correct;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_sensitive_columns ON public.profiles;
CREATE TRIGGER trg_guard_profile_sensitive_columns
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.guard_profile_sensitive_columns();

-- ============================================================================
-- 2. EXAMS TABLE (With Azota Scheduling, Password, Result/Answer Modes)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.exams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    creator_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    subject TEXT DEFAULT 'Tổng hợp',
    duration_minutes INTEGER NOT NULL DEFAULT 45,
    room_code VARCHAR(10) UNIQUE,
    mode TEXT NOT NULL DEFAULT 'practice' CHECK (mode IN ('practice', 'official')),
    shuffle_questions BOOLEAN NOT NULL DEFAULT true,
    shuffle_options BOOLEAN NOT NULL DEFAULT true,
    is_public BOOLEAN NOT NULL DEFAULT true,
    total_questions INTEGER NOT NULL DEFAULT 0,
    class_id UUID,
    start_at TIMESTAMPTZ,
    end_at TIMESTAMPTZ,
    access_password_hash TEXT,
    max_attempts INTEGER DEFAULT 1,
    show_result_mode TEXT DEFAULT 'immediate' CHECK (show_result_mode IN ('immediate', 'after_end', 'never')),
    show_answer_mode TEXT DEFAULT 'after_end' CHECK (show_answer_mode IN ('immediate', 'after_end', 'never')),
    exam_mode_strict BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS class_id UUID;
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS start_at TIMESTAMPTZ;
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS end_at TIMESTAMPTZ;
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS access_password_hash TEXT;
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS max_attempts INTEGER DEFAULT 1;
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS show_result_mode TEXT DEFAULT 'immediate';
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS show_answer_mode TEXT DEFAULT 'after_end';
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS exam_mode_strict BOOLEAN DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_exams_creator ON public.exams(creator_id);
CREATE INDEX IF NOT EXISTS idx_exams_room_code ON public.exams(room_code);
CREATE INDEX IF NOT EXISTS idx_exams_public ON public.exams(is_public) WHERE is_public = true;

-- ============================================================================
-- 3. QUESTIONS TABLE (PUBLIC / SAFE: NO CORRECT ANSWER FIELD)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
    order_index INTEGER NOT NULL,
    question_type TEXT NOT NULL DEFAULT 'multiple_choice' CHECK (question_type IN ('multiple_choice', 'true_false_group', 'short_answer')),
    content TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]'::jsonb,
    media_url TEXT,
    difficulty TEXT DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
    points NUMERIC(5,2) DEFAULT 0.25,
    chapter TEXT,
    cognitive_level TEXT CHECK (cognitive_level IN ('NB', 'TH', 'VD', 'VDC')),
    explanation TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS points NUMERIC(5,2) DEFAULT 0.25;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS chapter TEXT;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS cognitive_level TEXT;

CREATE INDEX IF NOT EXISTS idx_questions_exam_id ON public.questions(exam_id, order_index);

-- ============================================================================
-- 4. QUESTION_SECRET_KEYS TABLE (STRICT SECURED VAULT FOR TEACHER & RPC ONLY)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.question_secret_keys (
    question_id UUID PRIMARY KEY REFERENCES public.questions(id) ON DELETE CASCADE,
    exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
    correct_answer JSONB NOT NULL,
    explanation TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_question_secret_keys_exam ON public.question_secret_keys(exam_id);

CREATE TABLE IF NOT EXISTS public.question_keys (
    question_id UUID PRIMARY KEY REFERENCES public.questions(id) ON DELETE CASCADE,
    correct_option INTEGER[] NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 5. EXAM_SESSIONS & PROCTOR_LOGS (SERVER-AUTHORITATIVE EXAM LIFECYCLE)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.exam_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    class_student_id UUID,
    candidate_name TEXT,
    candidate_sbd TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deadline_at TIMESTAMPTZ NOT NULL,
    question_order JSONB NOT NULL,
    option_orders JSONB NOT NULL,
    draft_answers JSONB NOT NULL DEFAULT '{}'::jsonb,
    current_question INTEGER NOT NULL DEFAULT 1,
    answered_count INTEGER NOT NULL DEFAULT 0,
    tab_switches INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'force_submitted', 'expired')),
    submitted_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exam_sessions_exam ON public.exam_sessions(exam_id, status);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_user ON public.exam_sessions(user_id, exam_id);

CREATE TABLE IF NOT EXISTS public.proctor_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES public.exam_sessions(id) ON DELETE CASCADE,
    exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    detail TEXT,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_proctor_logs_session ON public.proctor_logs(session_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_proctor_logs_exam ON public.proctor_logs(exam_id, occurred_at DESC);

-- ============================================================================
-- 6. SUBMISSIONS TABLE (NO CLIENT INSERT ALLOWED; RPC ONLY)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES public.exam_sessions(id) ON DELETE SET NULL,
    exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    candidate_name TEXT,
    candidate_sbd TEXT,
    answers JSONB NOT NULL,
    score NUMERIC(5,2) NOT NULL DEFAULT 0,
    total_questions INTEGER NOT NULL,
    correct_count INTEGER NOT NULL DEFAULT 0,
    time_spent_seconds INTEGER NOT NULL DEFAULT 0,
    tab_switches INTEGER NOT NULL DEFAULT 0,
    exp_awarded INTEGER NOT NULL DEFAULT 0,
    rank_tier TEXT NOT NULL DEFAULT 'D',
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.submissions ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES public.exam_sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_submissions_exam_id ON public.submissions(exam_id);
CREATE INDEX IF NOT EXISTS idx_submissions_user_id ON public.submissions(user_id);
CREATE INDEX IF NOT EXISTS idx_submissions_score ON public.submissions(exam_id, score DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_submissions_session_id ON public.submissions(session_id) WHERE session_id IS NOT NULL;

-- Isolated Review Vault (Hides correct_answer & review_details until teacher/mode permits)
CREATE TABLE IF NOT EXISTS public.submission_reviews (
    submission_id UUID PRIMARY KEY REFERENCES public.submissions(id) ON DELETE CASCADE,
    exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
    review_details JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_submission_reviews_exam ON public.submission_reviews(exam_id);

-- ============================================================================
-- 7. ROW LEVEL SECURITY (RLS) POLICIES (IDEMPOTENT)
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_secret_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proctor_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submission_reviews ENABLE ROW LEVEL SECURITY;

-- Profiles
DROP POLICY IF EXISTS "Public profiles are viewable by everyone" ON public.profiles;
CREATE POLICY "Public profiles are viewable by everyone"
ON public.profiles FOR SELECT USING (true);

DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile"
ON public.profiles FOR UPDATE USING (auth.uid() = id);

-- Exams
DROP POLICY IF EXISTS "Anyone can view public exams or exams they created" ON public.exams;
CREATE POLICY "Anyone can view public exams or exams they created"
ON public.exams FOR SELECT USING (is_public = true OR creator_id = auth.uid());

DROP POLICY IF EXISTS "Authenticated users can create exams" ON public.exams;
CREATE POLICY "Authenticated users can create exams"
ON public.exams FOR INSERT WITH CHECK (auth.role() = 'authenticated' AND (creator_id = auth.uid() OR creator_id IS NULL));

DROP POLICY IF EXISTS "Exam creators can update their own exams" ON public.exams;
CREATE POLICY "Exam creators can update their own exams"
ON public.exams FOR UPDATE USING (creator_id = auth.uid());

DROP POLICY IF EXISTS "Exam creators can delete their own exams" ON public.exams;
CREATE POLICY "Exam creators can delete their own exams"
ON public.exams FOR DELETE USING (creator_id = auth.uid());

-- Questions
DROP POLICY IF EXISTS "Anyone can view questions of readable exams" ON public.questions;
CREATE POLICY "Anyone can view questions of readable exams"
ON public.questions FOR SELECT
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = questions.exam_id
    AND (e.is_public = true OR e.creator_id = auth.uid())
));

DROP POLICY IF EXISTS "Exam creators can manage questions" ON public.questions;
CREATE POLICY "Exam creators can manage questions"
ON public.questions FOR ALL
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = questions.exam_id
    AND e.creator_id = auth.uid()
));

-- Question Secret Keys (Teachers or Practice Mode only)
DROP POLICY IF EXISTS "Exam creators can manage question secret keys" ON public.question_secret_keys;
CREATE POLICY "Exam creators can manage question secret keys"
ON public.question_secret_keys FOR ALL
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = question_secret_keys.exam_id
    AND e.creator_id = auth.uid()
));

DROP POLICY IF EXISTS "Students can view question secret keys only in practice mode" ON public.question_secret_keys;
CREATE POLICY "Students can view question secret keys only in practice mode"
ON public.question_secret_keys FOR SELECT
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = question_secret_keys.exam_id
    AND (e.creator_id = auth.uid() OR e.mode = 'practice')
));

-- Exam Sessions & Proctor Logs
DROP POLICY IF EXISTS "Students can view their own exam sessions" ON public.exam_sessions;
CREATE POLICY "Students can view their own exam sessions"
ON public.exam_sessions FOR SELECT USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Exam creators can view all sessions for their exams" ON public.exam_sessions;
CREATE POLICY "Exam creators can view all sessions for their exams"
ON public.exam_sessions FOR SELECT
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = exam_sessions.exam_id
    AND e.creator_id = auth.uid()
));

DROP POLICY IF EXISTS "Exam creators can view proctor logs for their exams" ON public.proctor_logs;
CREATE POLICY "Exam creators can view proctor logs for their exams"
ON public.proctor_logs FOR SELECT
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = proctor_logs.exam_id
    AND e.creator_id = auth.uid()
));

-- Submissions (STRICT: NO CLIENT INSERT)
DROP POLICY IF EXISTS "Anyone can insert submission via client or RPC" ON public.submissions;

DROP POLICY IF EXISTS "Students can view their own submissions" ON public.submissions;
CREATE POLICY "Students can view their own submissions"
ON public.submissions FOR SELECT
USING (
    user_id = auth.uid()
    AND EXISTS (
        SELECT 1 FROM public.exams e
        WHERE e.id = submissions.exam_id
          AND (
              e.show_result_mode = 'immediate'
              OR (e.show_result_mode = 'after_end' AND e.end_at IS NOT NULL AND NOW() >= e.end_at)
          )
    )
);

DROP POLICY IF EXISTS "Exam creators can view all submissions for their exams" ON public.submissions;
CREATE POLICY "Exam creators can view all submissions for their exams"
ON public.submissions FOR SELECT
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = submissions.exam_id
    AND e.creator_id = auth.uid()
));

DROP POLICY IF EXISTS "Exam creators can view submission reviews" ON public.submission_reviews;
CREATE POLICY "Exam creators can view submission reviews"
ON public.submission_reviews FOR SELECT
USING (EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = submission_reviews.exam_id
    AND e.creator_id = auth.uid()
));

-- ============================================================================
-- 8. HELPER: Shuffle option indices keeping "Cả A..." / "Tất cả..." anchored
-- ============================================================================
CREATE OR REPLACE FUNCTION public.internal_build_shuffled_options(
    p_options JSONB,
    p_should_shuffle BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
    v_len INTEGER := COALESCE(jsonb_array_length(p_options), 0);
    v_anchored INTEGER[] := '{}';
    v_movable INTEGER[] := '{}';
    v_idx INTEGER;
    v_opt_text TEXT;
    v_result INTEGER[];
BEGIN
    IF v_len <= 1 OR NOT p_should_shuffle THEN
        SELECT COALESCE(array_agg(i), '{}') INTO v_result
        FROM generate_series(0, GREATEST(v_len - 1, -1)) AS i;
        RETURN to_jsonb(v_result);
    END IF;

    FOR v_idx IN 0..(v_len - 1) LOOP
        v_opt_text := LOWER(COALESCE(p_options->>v_idx, ''));
        IF v_opt_text LIKE '%cả a%'
           OR v_opt_text LIKE '%tất cả đều%'
           OR v_opt_text LIKE '%tất cả các phương án%' THEN
            v_anchored := array_append(v_anchored, v_idx);
        ELSE
            v_movable := array_append(v_movable, v_idx);
        END IF;
    END LOOP;

    SELECT COALESCE(array_agg(x ORDER BY random()), '{}') INTO v_movable
    FROM unnest(v_movable) AS x;

    v_result := v_movable || v_anchored;
    RETURN to_jsonb(v_result);
END;
$$;

-- ============================================================================
-- 9. RPC 1: start_exam (Validates schedule/password/attempts, shuffles server-side)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.start_exam(
    p_exam_id UUID,
    p_password TEXT DEFAULT NULL,
    p_candidate_name TEXT DEFAULT NULL,
    p_candidate_sbd TEXT DEFAULT NULL,
    p_class_student_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_exam RECORD;
    v_uid UUID := auth.uid();
    v_attempt_count INTEGER := 0;
    v_is_allowed BOOLEAN := false;
    v_session RECORD;
    v_q RECORD;
    v_q_order JSONB := '[]'::jsonb;
    v_opt_orders JSONB := '{}'::jsonb;
    v_opt_perm JSONB;
    v_questions_payload JSONB := '[]'::jsonb;
    v_raw_options JSONB;
    v_shuffled_options JSONB;
    v_perm_idx INTEGER;
BEGIN
    SELECT * INTO v_exam FROM public.exams WHERE id = p_exam_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exam not found';
    END IF;

    IF NOT v_exam.is_public THEN
        v_is_allowed := (v_uid IS NOT NULL AND v_uid = v_exam.creator_id);
        IF NOT v_is_allowed AND v_exam.class_id IS NOT NULL THEN
            SELECT EXISTS (
                SELECT 1 FROM public.class_students cs
                WHERE cs.class_id = v_exam.class_id
                  AND (
                      (v_uid IS NOT NULL AND cs.linked_user_id = v_uid)
                      OR (p_class_student_id IS NOT NULL AND cs.id = p_class_student_id)
                  )
            ) INTO v_is_allowed;
        END IF;
        IF NOT v_is_allowed THEN
            RAISE EXCEPTION 'Private exam: access denied';
        END IF;
    END IF;

    IF v_exam.start_at IS NOT NULL AND NOW() < v_exam.start_at THEN
        RAISE EXCEPTION 'Exam has not started yet';
    END IF;

    IF v_exam.end_at IS NOT NULL AND NOW() > v_exam.end_at THEN
        RAISE EXCEPTION 'Exam window has closed';
    END IF;

    IF v_exam.access_password_hash IS NOT NULL AND v_exam.access_password_hash <> '' THEN
        IF p_password IS NULL OR crypt(p_password, v_exam.access_password_hash) <> v_exam.access_password_hash THEN
            RAISE EXCEPTION 'Invalid exam password';
        END IF;
    END IF;

    -- Resume active in-progress session if still valid
    IF v_uid IS NOT NULL THEN
        SELECT * INTO v_session
        FROM public.exam_sessions
        WHERE exam_id = p_exam_id
          AND user_id = v_uid
          AND status = 'in_progress'
          AND deadline_at > NOW()
        ORDER BY started_at DESC
        LIMIT 1;
    ELSIF p_class_student_id IS NOT NULL THEN
        SELECT * INTO v_session
        FROM public.exam_sessions
        WHERE exam_id = p_exam_id
          AND class_student_id = p_class_student_id
          AND status = 'in_progress'
          AND deadline_at > NOW()
        ORDER BY started_at DESC
        LIMIT 1;
    END IF;

    IF v_session.id IS NULL THEN
        -- Enforce max_attempts for authenticated or roster-linked candidates
        IF v_exam.max_attempts IS NOT NULL AND v_exam.max_attempts > 0 THEN
            IF v_uid IS NOT NULL THEN
                SELECT COUNT(*) INTO v_attempt_count
                FROM public.exam_sessions
                WHERE exam_id = p_exam_id AND user_id = v_uid AND status <> 'expired';
            ELSIF p_class_student_id IS NOT NULL THEN
                SELECT COUNT(*) INTO v_attempt_count
                FROM public.exam_sessions
                WHERE exam_id = p_exam_id AND class_student_id = p_class_student_id AND status <> 'expired';
            END IF;

            IF v_attempt_count >= v_exam.max_attempts THEN
                RAISE EXCEPTION 'Maximum exam attempts reached';
            END IF;
        END IF;

        -- Build server-side question & option permutations
        FOR v_q IN
            SELECT id, options, question_type
            FROM public.questions
            WHERE exam_id = p_exam_id
            ORDER BY CASE WHEN v_exam.shuffle_questions THEN random() ELSE order_index::DOUBLE PRECISION END ASC
        LOOP
            v_q_order := v_q_order || to_jsonb(v_q.id);
            IF v_q.question_type = 'multiple_choice' THEN
                v_opt_perm := public.internal_build_shuffled_options(v_q.options, v_exam.shuffle_options);
            ELSE
                v_opt_perm := public.internal_build_shuffled_options(v_q.options, false);
            END IF;
            v_opt_orders := jsonb_set(v_opt_orders, ARRAY[v_q.id::TEXT], v_opt_perm);
        END LOOP;

        INSERT INTO public.exam_sessions (
            exam_id,
            user_id,
            class_student_id,
            candidate_name,
            candidate_sbd,
            started_at,
            deadline_at,
            question_order,
            option_orders
        ) VALUES (
            p_exam_id,
            v_uid,
            p_class_student_id,
            p_candidate_name,
            p_candidate_sbd,
            NOW(),
            NOW() + (GREATEST(1, v_exam.duration_minutes) || ' minutes')::INTERVAL,
            v_q_order,
            v_opt_orders
        )
        RETURNING * INTO v_session;
    END IF;

    -- Build safe questions payload (STRICTLY NO correct_answer)
    FOR v_q IN
        SELECT q.id, q.order_index, q.question_type, q.content, q.options, q.media_url, q.difficulty, q.points, q.chapter, q.cognitive_level
        FROM jsonb_array_elements_text(v_session.question_order) WITH ORDINALITY AS ord(q_id, pos)
        JOIN public.questions q ON q.id = ord.q_id::UUID
        ORDER BY ord.pos ASC
    LOOP
        v_raw_options := v_q.options;
        v_opt_perm := COALESCE(v_session.option_orders->(v_q.id::TEXT), '[]'::jsonb);
        v_shuffled_options := '[]'::jsonb;

        IF jsonb_array_length(v_opt_perm) > 0 THEN
            FOR v_perm_idx IN 0..(jsonb_array_length(v_opt_perm) - 1) LOOP
                v_shuffled_options := v_shuffled_options || jsonb_build_array(
                    v_raw_options->((v_opt_perm->>v_perm_idx)::INTEGER)
                );
            END LOOP;
        ELSE
            v_shuffled_options := v_raw_options;
        END IF;

        v_questions_payload := v_questions_payload || jsonb_build_object(
            'id', v_q.id,
            'order_index', v_q.order_index,
            'question_type', v_q.question_type,
            'content', v_q.content,
            'options', v_shuffled_options,
            'media_url', v_q.media_url,
            'difficulty', v_q.difficulty,
            'points', COALESCE(v_q.points, 0.25),
            'chapter', v_q.chapter,
            'cognitive_level', v_q.cognitive_level
        );
    END LOOP;

    RETURN jsonb_build_object(
        'session_id', v_session.id,
        'exam_id', v_exam.id,
        'title', v_exam.title,
        'subject', v_exam.subject,
        'duration_minutes', v_exam.duration_minutes,
        'mode', v_exam.mode,
        'exam_mode_strict', COALESCE(v_exam.exam_mode_strict, true),
        'server_now', NOW(),
        'started_at', v_session.started_at,
        'deadline_at', v_session.deadline_at,
        'draft_answers', v_session.draft_answers,
        'current_question', v_session.current_question,
        'tab_switches', v_session.tab_switches,
        'questions', v_questions_payload
    );
END;
$$;

-- ============================================================================
-- 10. RPC 2: save_exam_draft (Persists progress & answers server-side)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.save_exam_draft(
    p_session_id UUID,
    p_draft_answers JSONB,
    p_current_question INTEGER DEFAULT 1,
    p_answered_count INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_session RECORD;
BEGIN
    SELECT * INTO v_session FROM public.exam_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exam session not found';
    END IF;

    IF v_session.user_id IS NOT NULL AND auth.uid() IS DISTINCT FROM v_session.user_id THEN
        RAISE EXCEPTION 'Unauthorized session access';
    END IF;

    IF v_session.status <> 'in_progress' THEN
        RETURN jsonb_build_object('saved', false, 'status', v_session.status);
    END IF;

    IF NOW() > v_session.deadline_at + INTERVAL '30 seconds' THEN
        RETURN jsonb_build_object('saved', false, 'status', 'expired');
    END IF;

    UPDATE public.exam_sessions
    SET
        draft_answers = COALESCE(p_draft_answers, '{}'::jsonb),
        current_question = GREATEST(1, COALESCE(p_current_question, 1)),
        answered_count = GREATEST(0, COALESCE(p_answered_count, 0)),
        updated_at = NOW()
    WHERE id = p_session_id;

    RETURN jsonb_build_object('saved', true, 'server_now', NOW());
END;
$$;

-- ============================================================================
-- 11. RPC 3: log_proctor_event (Atomic violation logging + counter increment)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.log_proctor_event(
    p_session_id UUID,
    p_event_type TEXT,
    p_detail TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_session RECORD;
    v_new_count INTEGER;
BEGIN
    SELECT * INTO v_session FROM public.exam_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exam session not found';
    END IF;

    IF v_session.user_id IS NOT NULL AND auth.uid() IS DISTINCT FROM v_session.user_id THEN
        RAISE EXCEPTION 'Unauthorized';
    END IF;

    IF v_session.status <> 'in_progress' THEN
        RETURN jsonb_build_object('logged', false, 'tab_switches', v_session.tab_switches);
    END IF;

    INSERT INTO public.proctor_logs (session_id, exam_id, event_type, detail)
    VALUES (p_session_id, v_session.exam_id, COALESCE(p_event_type, 'unknown'), p_detail);

    UPDATE public.exam_sessions
    SET tab_switches = tab_switches + 1, updated_at = NOW()
    WHERE id = p_session_id
    RETURNING tab_switches INTO v_new_count;

    RETURN jsonb_build_object('logged', true, 'tab_switches', v_new_count);
END;
$$;

-- ============================================================================
-- 12. INTERNAL GRADING HELPER (Decodes shuffled options & GDPT 2018 weights)
-- ============================================================================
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
    v_new_total_exp INTEGER := 0;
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

    -- Idempotent return if already submitted (with full result/answer visibility guard)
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

    -- Enforce server deadline: if past deadline + 30s grace, use latest persisted draft_answers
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

        -- Lookup answer by question UUID first, fallback to order_index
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
            -- Decode shuffled option indices back to original option indices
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

-- ============================================================================
-- 13. RPC 4 & 5: submit_exam & force_submit_session
-- ============================================================================
DROP FUNCTION IF EXISTS public.submit_exam(UUID, JSONB, INTEGER, INTEGER, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.submit_exam(
    p_session_id UUID,
    p_answers JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_session RECORD;
BEGIN
    SELECT * INTO v_session FROM public.exam_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exam session not found';
    END IF;
    IF v_session.user_id IS NOT NULL AND auth.uid() IS DISTINCT FROM v_session.user_id THEN
        RAISE EXCEPTION 'Unauthorized submit attempt';
    END IF;
    RETURN public.internal_grade_session(p_session_id, p_answers, 'submitted');
END;
$$;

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

-- Revoke direct client execution of internal helpers
REVOKE ALL ON FUNCTION public.internal_grade_session(UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.internal_build_shuffled_options(JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- Secured RPC: get_submission_detail (respects show_result_mode & show_answer_mode)
CREATE OR REPLACE FUNCTION public.get_submission_detail(p_submission_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_sub RECORD;
    v_exam RECORD;
    v_review JSONB := '[]'::jsonb;
    v_is_teacher BOOLEAN := false;
    v_can_show_result BOOLEAN := false;
    v_can_show_answer BOOLEAN := false;
BEGIN
    SELECT * INTO v_sub FROM public.submissions WHERE id = p_submission_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Submission not found';
    END IF;

    SELECT * INTO v_exam FROM public.exams WHERE id = v_sub.exam_id;
    v_is_teacher := (auth.uid() IS NOT NULL AND auth.uid() = v_exam.creator_id);

    IF NOT v_is_teacher AND (auth.uid() IS NULL OR v_sub.user_id IS DISTINCT FROM auth.uid()) THEN
        RAISE EXCEPTION 'Unauthorized submission access';
    END IF;

    v_can_show_result := v_is_teacher
        OR v_exam.show_result_mode = 'immediate'
        OR (v_exam.show_result_mode = 'after_end' AND v_exam.end_at IS NOT NULL AND NOW() >= v_exam.end_at);

    v_can_show_answer := v_is_teacher
        OR v_exam.mode = 'practice'
        OR v_exam.show_answer_mode = 'immediate'
        OR (v_exam.show_answer_mode = 'after_end' AND v_exam.end_at IS NOT NULL AND NOW() >= v_exam.end_at);

    IF v_can_show_answer THEN
        SELECT COALESCE(sr.review_details, '[]'::jsonb) INTO v_review
        FROM public.submission_reviews sr
        WHERE sr.submission_id = p_submission_id;
    END IF;

    RETURN jsonb_build_object(
        'submission_id', v_sub.id,
        'exam_id', v_sub.exam_id,
        'score', CASE WHEN v_can_show_result THEN v_sub.score ELSE NULL END,
        'correct_count', CASE WHEN v_can_show_result THEN v_sub.correct_count ELSE NULL END,
        'total_questions', v_sub.total_questions,
        'time_spent_seconds', v_sub.time_spent_seconds,
        'tab_switches', v_sub.tab_switches,
        'submitted_at', v_sub.submitted_at,
        'review_details', COALESCE(v_review, '[]'::jsonb)
    );
END;
$$;

-- ============================================================================
-- 14. TRIGGER: Automatic Profile Creation on User Signup
-- ============================================================================
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_base_username TEXT;
    v_final_username TEXT;
    v_safe_role TEXT;
BEGIN
    v_base_username := COALESCE(
        NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''),
        NULLIF(TRIM(NEW.raw_user_meta_data->>'username'), ''),
        NULLIF(split_part(COALESCE(NEW.email, ''), '@', 1), ''),
        'user'
    );

    IF EXISTS (SELECT 1 FROM public.profiles WHERE username = v_base_username) THEN
        v_final_username := v_base_username || '_' || substr(NEW.id::text, 1, 6);
    ELSE
        v_final_username := v_base_username;
    END IF;

    v_safe_role := CASE
        WHEN NEW.raw_user_meta_data->>'role' = 'teacher' THEN 'teacher'
        ELSE 'student'
    END;

    INSERT INTO public.profiles (id, username, avatar_url, role)
    VALUES (
        NEW.id,
        v_final_username,
        COALESCE(NEW.raw_user_meta_data->>'avatar_url', 'assets/avatars/default.png'),
        v_safe_role
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 15. CLASSES & CLASS_STUDENTS (AZOTA CLASSROOM ROSTER MANAGEMENT)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.classes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    teacher_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    academic_year TEXT DEFAULT '2026-2027',
    class_code VARCHAR(12) UNIQUE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_classes_teacher ON public.classes(teacher_id);
CREATE INDEX IF NOT EXISTS idx_classes_code ON public.classes(class_code);

CREATE TABLE IF NOT EXISTS public.class_students (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    student_code TEXT,
    linked_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_class_students_class ON public.class_students(class_id);

ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_students ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Teachers manage their own classes" ON public.classes;
CREATE POLICY "Teachers manage their own classes"
ON public.classes FOR ALL USING (teacher_id = auth.uid());

DROP POLICY IF EXISTS "Students can view classes by code or membership" ON public.classes;
CREATE POLICY "Students can view classes by code or membership"
ON public.classes FOR SELECT USING (true);

DROP POLICY IF EXISTS "Teachers manage students in their classes" ON public.class_students;
CREATE POLICY "Teachers manage students in their classes"
ON public.class_students FOR ALL
USING (EXISTS (
    SELECT 1 FROM public.classes c WHERE c.id = class_students.class_id AND c.teacher_id = auth.uid()
));

DROP POLICY IF EXISTS "Students can view class roster to identify themselves" ON public.class_students;
CREATE POLICY "Students can view class roster to identify themselves"
ON public.class_students FOR SELECT USING (true);

-- ============================================================================
-- 16. HOMEWORKS & HOMEWORK_SUBMISSIONS + STORAGE BUCKET (homework-files)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.homeworks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    teacher_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    class_id UUID REFERENCES public.classes(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT,
    attachment_url TEXT,
    due_at TIMESTAMPTZ,
    max_score NUMERIC(5,2) NOT NULL DEFAULT 10.0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_homeworks_teacher ON public.homeworks(teacher_id);
CREATE INDEX IF NOT EXISTS idx_homeworks_class ON public.homeworks(class_id);

CREATE TABLE IF NOT EXISTS public.homework_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    homework_id UUID NOT NULL REFERENCES public.homeworks(id) ON DELETE CASCADE,
    student_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    class_student_id UUID REFERENCES public.class_students(id) ON DELETE SET NULL,
    student_name TEXT NOT NULL,
    image_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
    graded_image_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
    score NUMERIC(5,2),
    teacher_comment TEXT,
    status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'graded', 'returned')),
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    graded_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_hw_submissions_hw ON public.homework_submissions(homework_id);

ALTER TABLE public.homeworks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.homework_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Teachers manage their homeworks" ON public.homeworks;
CREATE POLICY "Teachers manage their homeworks"
ON public.homeworks FOR ALL USING (teacher_id = auth.uid());

DROP POLICY IF EXISTS "Readable homeworks for students" ON public.homeworks;
CREATE POLICY "Readable homeworks for students"
ON public.homeworks FOR SELECT USING (true);

DROP POLICY IF EXISTS "Students can submit homework" ON public.homework_submissions;
CREATE POLICY "Students can submit homework"
ON public.homework_submissions FOR INSERT
WITH CHECK (
    auth.role() = 'authenticated'
    AND score IS NULL
    AND status = 'submitted'
    AND graded_image_urls = '[]'::jsonb
    AND (student_id = auth.uid() OR student_id IS NULL)
);

DROP POLICY IF EXISTS "Students view own homework submissions" ON public.homework_submissions;
CREATE POLICY "Students view own homework submissions"
ON public.homework_submissions FOR SELECT USING (student_id = auth.uid());

DROP POLICY IF EXISTS "Teachers manage submissions of their homeworks" ON public.homework_submissions;
CREATE POLICY "Teachers manage submissions of their homeworks"
ON public.homework_submissions FOR ALL
USING (EXISTS (
    SELECT 1 FROM public.homeworks h WHERE h.id = homework_submissions.homework_id AND h.teacher_id = auth.uid()
));

-- Storage Bucket for Homework Attachments & Graded Canvases
INSERT INTO storage.buckets (id, name, public)
VALUES ('homework-files', 'homework-files', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public read homework-files" ON storage.objects;
CREATE POLICY "Public read homework-files"
ON storage.objects FOR SELECT USING (bucket_id = 'homework-files');

DROP POLICY IF EXISTS "Authenticated upload homework-files" ON storage.objects;
CREATE POLICY "Authenticated upload homework-files"
ON storage.objects FOR INSERT
WITH CHECK (bucket_id = 'homework-files' AND auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Teachers update homework-files" ON storage.objects;
CREATE POLICY "Teachers update homework-files"
ON storage.objects FOR UPDATE
USING (
    bucket_id = 'homework-files'
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('teacher', 'admin'))
);

DROP POLICY IF EXISTS "Teachers delete homework-files" ON storage.objects;
CREATE POLICY "Teachers delete homework-files"
ON storage.objects FOR DELETE
USING (
    bucket_id = 'homework-files'
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('teacher', 'admin'))
);

-- ============================================================================
-- 17. QUESTION_BANK (TEACHER MATRIX REPOSITORY)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.question_bank (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    teacher_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    subject TEXT NOT NULL DEFAULT 'Tổng hợp',
    chapter TEXT NOT NULL DEFAULT 'Chung',
    cognitive_level TEXT NOT NULL DEFAULT 'NB' CHECK (cognitive_level IN ('NB', 'TH', 'VD', 'VDC')),
    question_type TEXT NOT NULL DEFAULT 'multiple_choice' CHECK (question_type IN ('multiple_choice', 'true_false_group', 'short_answer')),
    content TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]'::jsonb,
    correct_answer JSONB NOT NULL,
    points NUMERIC(5,2) NOT NULL DEFAULT 0.25,
    explanation TEXT,
    media_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_question_bank_teacher ON public.question_bank(teacher_id, subject, chapter, cognitive_level);

ALTER TABLE public.question_bank ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Teachers manage their own question bank" ON public.question_bank;
CREATE POLICY "Teachers manage their own question bank"
ON public.question_bank FOR ALL USING (teacher_id = auth.uid());

-- ============================================================================
-- 18. IDEMPOTENT FOREIGN KEY & REALTIME PUBLICATION ACTIVATION
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_exams_class_id'
    ) THEN
        ALTER TABLE public.exams
            ADD CONSTRAINT fk_exams_class_id
            FOREIGN KEY (class_id) REFERENCES public.classes(id) ON DELETE SET NULL;
    END IF;
END $$;

DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.exam_sessions, public.proctor_logs;
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END;
END $$;

-- ============================================================================
-- 19. EXAM_ATTEMPTS (SERVER-SCORED VIA submit_attempt RPC) & ROOM_SESSIONS RLS
-- ============================================================================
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

CREATE INDEX IF NOT EXISTS idx_exam_attempts_user_id ON public.exam_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_id ON public.exam_attempts(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_submitted_at ON public.exam_attempts(submitted_at DESC);

ALTER TABLE public.exam_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can insert exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Users can insert their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Users can update their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Users can upsert their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Students can view their own exam attempts" ON public.exam_attempts;
DROP POLICY IF EXISTS "Exam creators can view attempts for their exams" ON public.exam_attempts;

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

    SELECT COUNT(*) INTO v_client_violations
    FROM jsonb_array_elements(v_violations) AS elem
    WHERE jsonb_typeof(elem) = 'object';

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
