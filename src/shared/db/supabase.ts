/**
 * src/shared/db/supabase.ts - Supabase BaaS Cloud Sync & Realtime Multiplayer Client
 * Integrates PostgreSQL tables: profiles, quizzes, questions, exam_attempts, room_sessions
 */

import { createClient, type SupabaseClient, type RealtimeChannel } from '@supabase/supabase-js';
import type { Exam, ExamAttempt, RoomParticipant, RoomSession } from '../types';

const PIN_REGEX = /^\d{6}$/;

export interface CloudSyncResult {
  ok: boolean;
  error?: string;
}

export interface CloudQuizzesResult {
  quizzes: Exam[];
  error: string | null;
}

export function isValidRoomPin(pin: string): boolean {
  return PIN_REGEX.test(pin);
}

export function isAllowedSupabaseUrl(rawUrl: string, isProd: boolean): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.supabase.co')) {
      return true;
    }
    if (!isProd && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    return false;
  } catch {
    return false;
  }
}

// Optional user-configured keys via Vite env or localStorage (no dead hardcoded fallback URL)
export class SupabaseSyncService {
  private client: SupabaseClient | null = null;
  private currentRoomChannel: RealtimeChannel | null = null;
  private currentUserId: string | null = null;

  constructor() {
    this.initClient();
  }

  private getStorageItem(key: string): string | null {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
      if (typeof localStorage !== 'undefined') {
        return localStorage.getItem(key);
      }
    } catch {
      return null;
    }
    return null;
  }

  private initClient(): void {
    const metaEnv =
      typeof import.meta !== 'undefined'
        ? (import.meta as unknown as { env?: Record<string, string | boolean | undefined> }).env
        : undefined;
    const isProd = Boolean(metaEnv?.PROD);
    const envUrl = typeof metaEnv?.VITE_SUPABASE_URL === 'string' ? metaEnv.VITE_SUPABASE_URL : '';
    const envKey =
      typeof metaEnv?.VITE_SUPABASE_ANON_KEY === 'string' ? metaEnv.VITE_SUPABASE_ANON_KEY : '';

    const nodeEnvUrl = typeof process !== 'undefined' ? process.env?.VITE_SUPABASE_URL || '' : '';
    const nodeEnvKey =
      typeof process !== 'undefined' ? process.env?.VITE_SUPABASE_ANON_KEY || '' : '';

    // In production, never allow untrusted localStorage overrides for Supabase endpoint/keys.
    const rawUrl = (
      envUrl ||
      nodeEnvUrl ||
      (isProd ? '' : this.getStorageItem('omniquiz_supabase_url') || '')
    ).trim();

    const anonKey = (
      envKey ||
      nodeEnvKey ||
      (isProd ? '' : this.getStorageItem('omniquiz_supabase_key') || '')
    ).trim();

    if (!rawUrl || !anonKey) {
      this.client = null;
      return;
    }

    if (!isAllowedSupabaseUrl(rawUrl, isProd)) {
      console.warn('[Supabase Init Warning] Blocked untrusted Supabase URL:', rawUrl);
      this.client = null;
      return;
    }

    try {
      this.client = createClient(rawUrl, anonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
        },
        realtime: {
          params: {
            eventsPerSecond: 10,
          },
        },
      });
      if (this.client?.auth?.onAuthStateChange) {
        this.client.auth.onAuthStateChange((_event, session) => {
          this.currentUserId = session?.user?.id ?? null;
        });
      }
    } catch (err) {
      console.warn('[Supabase Init Warning] Running in offline mode:', err);
      this.client = null;
    }
  }

  public getClient(): SupabaseClient | null {
    return this.client;
  }

  public isConnected(): boolean {
    return this.client !== null;
  }

  /**
   * Sync Exam Attempt to Cloud
   */
  async syncAttemptToCloud(attempt: ExamAttempt): Promise<CloudSyncResult> {
    if (!this.client) {
      return { ok: false, error: 'Supabase client is not initialized (offline mode).' };
    }
    try {
      const { error } = await this.client.from('exam_attempts').upsert({
        id: attempt.id,
        exam_id: attempt.examId,
        exam_title: attempt.examTitle,
        mode: attempt.mode,
        started_at: new Date(attempt.startedAt).toISOString(),
        submitted_at: attempt.submittedAt ? new Date(attempt.submittedAt).toISOString() : null,
        answers: attempt.answers,
        score: attempt.score ?? 0,
        total_score: attempt.totalScore ?? 100,
        accuracy: attempt.accuracy ?? 0,
        violations_count: (attempt.violations ?? []).length,
        time_spent_json: attempt.timeSpentPerQuestion,
      });

      if (error) {
        return { ok: false, error: error.message || 'Failed to sync attempt to cloud.' };
      }
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[Supabase Sync Attempt Error]:', err);
      return { ok: false, error: message };
    }
  }

  /**
   * Fetch Public Cloud Quizzes
   */
  async fetchCloudQuizzes(limit = 50): Promise<CloudQuizzesResult> {
    if (!this.client) {
      return { quizzes: [], error: 'Supabase client is not initialized (offline mode).' };
    }
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 100);
    try {
      const { data, error } = await this.client
        .from('quizzes')
        .select('id, title, description, subject, duration_minutes, questions, created_at, updated_at')
        .eq('is_published', true)
        .order('created_at', { ascending: false })
        .limit(safeLimit);

      if (error) {
        return { quizzes: [], error: error.message || 'Failed to fetch cloud quizzes.' };
      }
      if (!data) {
        return { quizzes: [], error: null };
      }

      const quizzes = data.map((row: any) => ({
        id: String(row.id),
        title: row.title || 'Đề thi trực tuyến',
        description: row.description || '',
        subject: row.subject || 'Tổng hợp',
        durationMinutes: Number(row.duration_minutes) || 45,
        totalQuestions: Array.isArray(row.questions) ? row.questions.length : 0,
        createdAt: row.created_at,
        updatedAt: row.updated_at || row.created_at,
        questions: Array.isArray(row.questions) ? row.questions : [],
      }));

      return { quizzes, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[Supabase Fetch Quizzes Error]:', err);
      return { quizzes: [], error: message };
    }
  }

  /**
   * Join or Create Realtime 6-digit PIN Room
   */
  joinRealtimeRoom(
    pin: string,
    participant: RoomParticipant,
    onRoomUpdate: (session: Partial<RoomSession>) => void,
    onHostAction?: (action: string, payload?: unknown) => void
  ): RealtimeChannel | null {
    if (!this.client) return null;

    if (!isValidRoomPin(pin)) {
      console.warn('[Supabase Realtime] Invalid 6-digit room PIN:', pin);
      return null;
    }

    if (this.currentRoomChannel) {
      this.currentRoomChannel.unsubscribe();
      this.currentRoomChannel = null;
    }

    const presenceKey = this.currentUserId || participant.id;
    const channel = this.client.channel(`room_${pin}`, {
      config: {
        presence: {
          key: presenceKey,
        },
      },
    });

    // Handle Presence state sync
    channel
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        const participants: Record<string, RoomParticipant> = {};
        for (const [key, presences] of Object.entries(state)) {
          const latest = presences[presences.length - 1] as unknown as RoomParticipant;
          if (latest) {
            participants[key] = latest;
          }
        }
        onRoomUpdate({ participants });
      })
      .on('broadcast', { event: 'host_action' }, async (event) => {
        if (!onHostAction || !this.client) return;
        const payload = event.payload as
          | { action?: string; data?: unknown; hostId?: string; senderId?: string }
          | undefined;
        if (!payload?.action) return;

        const claimedHostId = payload.hostId ?? payload.senderId;
        if (!claimedHostId) {
          console.warn('[Supabase Realtime] Blocked host_action without hostId');
          return;
        }

        try {
          const { data: roomRow, error: roomErr } = await this.client
            .from('room_sessions')
            .select('host_id')
            .eq('pin', pin)
            .maybeSingle();

          if (roomErr || !roomRow || roomRow.host_id !== claimedHostId) {
            console.warn('[Supabase Realtime] Blocked unauthorized host_action');
            return;
          }

          onHostAction(payload.action, payload.data);
        } catch (err) {
          console.warn('[Supabase Realtime] Failed to verify host_id:', err);
        }
      })
      .on('broadcast', { event: 'participant_progress' }, (event) => {
        const p = event.payload as RoomParticipant;
        onRoomUpdate({
          participants: {
            [p.id]: p,
          },
        });
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await channel.track({ ...participant, id: presenceKey });
        }
      });

    this.currentRoomChannel = channel;
    return channel;
  }

  /**
   * Host sends global command (e.g. START_EXAM, FINISH_EXAM)
   */
  async broadcastHostAction(
    pin: string,
    action: string,
    data?: unknown,
    hostId?: string
  ): Promise<void> {
    if (!this.currentRoomChannel) return;
    await this.currentRoomChannel.send({
      type: 'broadcast',
      event: 'host_action',
      payload: {
        pin,
        action,
        data,
        hostId: hostId ?? this.currentUserId ?? undefined,
        timestamp: Date.now(),
      },
    });
  }

  /**
   * Participant broadcasts live progress updates
   */
  async broadcastProgress(participant: RoomParticipant): Promise<void> {
    if (!this.currentRoomChannel) return;
    await this.currentRoomChannel.send({
      type: 'broadcast',
      event: 'participant_progress',
      payload: participant,
    });
  }

  /**
   * Leave room channel
   */
  leaveRoom(): void {
    if (this.currentRoomChannel) {
      this.currentRoomChannel.unsubscribe();
      this.currentRoomChannel = null;
    }
  }

  // ==========================================================================
  // SUPABASE AUTH & USER PROFILE MODULE
  // ==========================================================================
  async signUp(email: string, password: string, username: string, role: 'student' | 'teacher' = 'student') {
    if (!this.client) throw new Error('Supabase Client chưa được khởi tạo');
    return this.client.auth.signUp({
      email,
      password,
      options: {
        data: {
          username,
          full_name: username,
          role,
        },
      },
    });
  }

  async signIn(email: string, password: string) {
    if (!this.client) throw new Error('Supabase Client chưa được khởi tạo');
    return this.client.auth.signInWithPassword({
      email,
      password,
    });
  }

  async signInWithGoogle() {
    if (!this.client) throw new Error('Supabase Client chưa được khởi tạo');
    return this.client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    });
  }

  async resetPassword(email: string) {
    if (!this.client) throw new Error('Supabase Client chưa được khởi tạo');
    return this.client.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/#reset-password`,
    });
  }

  async signOut() {
    this.currentUserId = null;
    if (!this.client) return;
    return this.client.auth.signOut();
  }

  async getCurrentSession() {
    if (!this.client) return null;
    const { data } = await this.client.auth.getSession();
    this.currentUserId = data.session?.user?.id ?? null;
    return data.session;
  }

  async getProfile(userId: string) {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (error) return null;
    return data;
  }

  // ==========================================================================
  // SECURED AZOTA SERVER-SIDE EXAM LIFECYCLE RPCs (5 RPCs)
  // ==========================================================================
  async startExamSession(params: {
    examId: string;
    password?: string;
    candidateName?: string;
    candidateSbd?: string;
    classStudentId?: string;
  }): Promise<{
    success: boolean;
    data?: {
      session_id: string;
      exam_id: string;
      title: string;
      subject: string;
      duration_minutes: number;
      mode: 'practice' | 'official';
      exam_mode_strict: boolean;
      server_now: string;
      started_at: string;
      deadline_at: string;
      draft_answers: Record<string, unknown>;
      current_question: number;
      tab_switches: number;
      questions: Array<{
        id: string;
        order_index: number;
        question_type: string;
        content: string;
        options: string[];
        media_url?: string;
        difficulty?: string;
        points?: number;
        chapter?: string;
        cognitive_level?: string;
      }>;
    };
    error?: string;
  }> {
    if (!this.client) return { success: false, error: 'Supabase chưa kết nối.' };
    try {
      const { data, error } = await this.client.rpc('start_exam', {
        p_exam_id: params.examId,
        p_password: params.password ?? null,
        p_candidate_name: params.candidateName ?? null,
        p_candidate_sbd: params.candidateSbd ?? null,
        p_class_student_id: params.classStudentId ?? null,
      });
      if (error) return { success: false, error: error.message };
      return { success: true, data };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async saveExamDraft(
    sessionId: string,
    draftAnswers: Record<string, unknown>,
    currentQuestion: number = 1,
    answeredCount: number = 0
  ): Promise<{ saved: boolean; status?: string }> {
    if (!this.client) return { saved: false };
    try {
      const { data, error } = await this.client.rpc('save_exam_draft', {
        p_session_id: sessionId,
        p_draft_answers: draftAnswers,
        p_current_question: currentQuestion,
        p_answered_count: answeredCount,
      });
      if (error || !data) return { saved: false };
      return data as { saved: boolean; status?: string };
    } catch {
      return { saved: false };
    }
  }

  async logProctorEvent(
    sessionId: string,
    eventType: string,
    detail: string = ''
  ): Promise<{ logged: boolean; tab_switches?: number }> {
    if (!this.client) return { logged: false };
    try {
      const { data, error } = await this.client.rpc('log_proctor_event', {
        p_session_id: sessionId,
        p_event_type: eventType,
        p_detail: detail,
      });
      if (error || !data) return { logged: false };
      return data as { logged: boolean; tab_switches?: number };
    } catch {
      return { logged: false };
    }
  }

  async submitExamViaRPC(
    sessionId: string,
    answers?: Record<string | number, unknown>
  ): Promise<{
    success: boolean;
    data?: {
      submission_id: string;
      session_id: string;
      exam_id: string;
      status: string;
      score: number | null;
      score100: number | null;
      total_questions: number;
      correct_count: number | null;
      accuracy: number | null;
      rank_tier: string | null;
      exp_earned: number;
      new_level?: number;
      streak_days?: number;
      time_spent_seconds: number;
      tab_switches: number;
      review_details?: unknown[];
    };
    error?: string;
  }> {
    if (!this.client) {
      return { success: false, error: 'Supabase chưa kết nối. Bài nộp được lưu cục bộ trên máy.' };
    }

    try {
      const { data, error } = await this.client.rpc('submit_exam', {
        p_session_id: sessionId,
        p_answers: answers ?? null,
      });

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true, data };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, error: msg };
    }
  }

  async forceSubmitSession(sessionId: string): Promise<{ success: boolean; error?: string }> {
    if (!this.client) return { success: false, error: 'Supabase chưa kết nối.' };
    try {
      const { error } = await this.client.rpc('force_submit_session', {
        p_session_id: sessionId,
      });
      if (error) return { success: false, error: error.message };
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async getSubmissionDetail(submissionId: string): Promise<{
    success: boolean;
    data?: {
      submission_id: string;
      exam_id: string;
      score: number | null;
      correct_count: number | null;
      total_questions: number;
      time_spent_seconds: number;
      tab_switches: number;
      submitted_at: string;
      review_details: Array<{
        question_id: string;
        order_index: number;
        question_type: string;
        points_max: number;
        points_awarded: number;
        option_order?: number[];
        user_answer: unknown;
        decoded_user_answer?: unknown;
        correct_answer: unknown;
        explanation?: string;
      }>;
    };
    error?: string;
  }> {
    if (!this.client) return { success: false, error: 'Supabase chưa kết nối.' };
    try {
      const { data, error } = await this.client.rpc('get_submission_detail', {
        p_submission_id: submissionId,
      });
      if (error) return { success: false, error: error.message };
      return { success: true, data };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Upsert question secret keys (Teacher / Creator only)
   */
  async saveQuestionSecretKeys(
    examId: string,
    keys: Array<{ questionId: string; correctAnswer: unknown; explanation?: string }>
  ): Promise<boolean> {
    if (!this.client) return false;
    try {
      const rows = keys.map((k) => ({
        question_id: k.questionId,
        exam_id: examId,
        correct_answer: k.correctAnswer,
        explanation: k.explanation || null,
      }));
      const { error } = await this.client.from('question_secret_keys').upsert(rows);
      return !error;
    } catch (err) {
      console.warn('[Supabase saveQuestionSecretKeys error]:', err);
      return false;
    }
  }
}

export const supabaseSync = new SupabaseSyncService();
