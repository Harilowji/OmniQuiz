/**
 * src/shared/db/supabase.ts - Supabase BaaS Cloud Sync & Realtime Multiplayer Client
 * Integrates PostgreSQL tables: profiles, quizzes, questions, exam_attempts, room_sessions
 */

import { createClient, type SupabaseClient, type RealtimeChannel } from '@supabase/supabase-js';
import type { Exam, ExamAttempt, RoomParticipant, RoomSession } from '../types';

// Default / fallback keys (can be overridden via localStorage or env)
const DEFAULT_SUPABASE_URL = 'https://xykbfxocdquvcvjcfbqt.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inh5a2JmeG9jZHF1dmN2amNmYnF0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3MjYwNDgzNDIsImV4cCI6MjA0MTYyNDM0Mn0.N5ZkFvFz4zB8m08hI286-9L5q8WqB3F1-m6b-0F7y5Y';

export class SupabaseSyncService {
  private client: SupabaseClient | null = null;
  private currentRoomChannel: RealtimeChannel | null = null;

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
    const metaEnv = typeof import.meta !== 'undefined' ? (import.meta as unknown as { env?: Record<string, string> }).env : undefined;
    const envUrl = metaEnv?.VITE_SUPABASE_URL;
    const envKey = metaEnv?.VITE_SUPABASE_ANON_KEY;

    const url =
      envUrl ||
      (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_URL) ||
      this.getStorageItem('omniquiz_supabase_url') ||
      DEFAULT_SUPABASE_URL;

    const anonKey =
      envKey ||
      (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_ANON_KEY) ||
      this.getStorageItem('omniquiz_supabase_key') ||
      DEFAULT_SUPABASE_ANON_KEY;

    try {
      this.client = createClient(url, anonKey, {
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
  async syncAttemptToCloud(attempt: ExamAttempt): Promise<boolean> {
    if (!this.client) return false;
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
        violations_count: attempt.violations.length,
        time_spent_json: attempt.timeSpentPerQuestion,
      });

      return !error;
    } catch (err) {
      console.warn('[Supabase Sync Attempt Error]:', err);
      return false;
    }
  }

  /**
   * Fetch Public Cloud Quizzes
   */
  async fetchCloudQuizzes(): Promise<Exam[]> {
    if (!this.client) return [];
    try {
      const { data, error } = await this.client
        .from('quizzes')
        .select('*')
        .eq('is_published', true)
        .order('created_at', { ascending: false });

      if (error || !data) return [];

      return data.map((row: any) => ({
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
    } catch (err) {
      console.warn('[Supabase Fetch Quizzes Error]:', err);
      return [];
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

    if (this.currentRoomChannel) {
      this.currentRoomChannel.unsubscribe();
      this.currentRoomChannel = null;
    }

    const channel = this.client.channel(`room_${pin}`, {
      config: {
        presence: {
          key: participant.id,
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
      .on('broadcast', { event: 'host_action' }, (event) => {
        if (onHostAction) {
          onHostAction(event.payload.action, event.payload.data);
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
          await channel.track(participant);
        }
      });

    this.currentRoomChannel = channel;
    return channel;
  }

  /**
   * Host sends global command (e.g. START_EXAM, FINISH_EXAM)
   */
  async broadcastHostAction(pin: string, action: string, data?: unknown): Promise<void> {
    if (!this.currentRoomChannel) return;
    await this.currentRoomChannel.send({
      type: 'broadcast',
      event: 'host_action',
      payload: { pin, action, data, timestamp: Date.now() },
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
    if (!this.client) return;
    return this.client.auth.signOut();
  }

  async getCurrentSession() {
    if (!this.client) return null;
    const { data } = await this.client.auth.getSession();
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
