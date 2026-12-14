/**
 * src/shared/db/offline-queue.ts - Offline-First Idempotent Sync Outbox Engine
 * Buffers exam attempts, submissions, profile updates, and exams keyed by idempotency ID (`attempt.id`).
 * Prevents duplicate network writes via per-key in-flight locks, isolates per-item failures,
 * never silently drops failed student submissions, and notifies UI listeners for Sync/Retry states.
 */

import { omniQuizDb, type PendingSyncItem } from './dexie-db';
import { supabaseSync } from './supabase';
import type { ExamAttempt } from '../types';

export type AttemptSyncState = 'idle' | 'syncing' | 'synced' | 'offline_saved' | 'error';

export interface AttemptSyncStatus {
  attemptId: string;
  state: AttemptSyncState;
  pendingCount: number;
  lastError?: string;
  updatedAt: number;
}

type StatusListener = (status: AttemptSyncStatus) => void;

export class OfflineSyncQueue {
  private isProcessing = false;
  private isInitialized = false;
  private inFlightAttempts = new Map<string, Promise<AttemptSyncStatus>>();
  private inFlightItemIds = new Set<string>();
  private statusByAttempt = new Map<string, AttemptSyncStatus>();
  private listeners = new Set<StatusListener>();
  private onlineHandler: (() => void) | null = null;
  private startupDrainTimer: ReturnType<typeof setTimeout> | null = null;

  public init(): void {
    if (this.isInitialized || typeof window === 'undefined') return;
    this.isInitialized = true;

    this.onlineHandler = () => {
      console.log('[OfflineSyncQueue] Network restored. Draining offline outbox...');
      void this.drainQueue();
    };
    window.addEventListener('online', this.onlineHandler);

    // Attempt initial drain on startup if online
    if (typeof navigator === 'undefined' || navigator.onLine) {
      this.startupDrainTimer = setTimeout(() => {
        void this.drainQueue();
      }, 3000);
    }
  }

  public destroy(): void {
    if (typeof window !== 'undefined' && this.onlineHandler) {
      window.removeEventListener('online', this.onlineHandler);
    }
    if (this.startupDrainTimer) {
      clearTimeout(this.startupDrainTimer);
      this.startupDrainTimer = null;
    }
    this.onlineHandler = null;
    this.isInitialized = false;
    this.isProcessing = false;
    this.inFlightAttempts.clear();
    this.inFlightItemIds.clear();
    this.listeners.clear();
  }

  /**
   * Subscribe to real-time sync state changes for Results / Sync Banner UI
   */
  public subscribeStatus(listener: StatusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getAttemptStatus(attemptId: string): AttemptSyncStatus | null {
    return this.statusByAttempt.get(attemptId) ?? null;
  }

  private emitStatus(status: AttemptSyncStatus): void {
    this.statusByAttempt.set(status.attemptId, status);
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch (err) {
        console.warn('[OfflineSyncQueue] Status listener error:', err);
      }
    }
  }

  private isBrowserOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  /**
   * Enqueue a pending sync task (idempotent when idempotencyKey is supplied)
   */
  public async enqueue(
    type: 'attempt' | 'submission' | 'profile' | 'exam',
    payload: any,
    idempotencyKey?: string
  ): Promise<string> {
    try {
      const id = await omniQuizDb.enqueuePendingSync(type, payload, idempotencyKey);
      return id;
    } catch (err) {
      console.warn('[OfflineSyncQueue] Failed to enqueue task locally:', err);
      return '';
    }
  }

  /**
   * Returns number of items awaiting cloud sync
   */
  public async getPendingCount(): Promise<number> {
    try {
      const items = await omniQuizDb.getPendingSyncQueue();
      return items.length;
    } catch {
      return 0;
    }
  }

  /**
   * Outbox-first sync for an ExamAttempt keyed by `attempt.id`.
   * Guarantees:
   * - Single in-flight request per `attempt.id` (blocks double-click & online-event duplicates).
   * - Persists to IndexedDB outbox BEFORE network call so F5/crash never loses the attempt.
   * - Marks `'offline_saved'` when offline / standalone, `'error'` on cloud failure (never dropped).
   */
  public async syncAttemptWithOutbox(attempt: ExamAttempt): Promise<AttemptSyncStatus> {
    const attemptId = attempt.id;
    const existingInFlight = this.inFlightAttempts.get(attemptId);
    if (existingInFlight) {
      return existingInFlight;
    }

    const work = this.executeAttemptSync(attempt).finally(() => {
      this.inFlightAttempts.delete(attemptId);
      this.inFlightItemIds.delete(attemptId);
    });

    this.inFlightAttempts.set(attemptId, work);
    this.inFlightItemIds.add(attemptId);
    return work;
  }

  private async executeAttemptSync(attempt: ExamAttempt): Promise<AttemptSyncStatus> {
    const attemptId = attempt.id;

    // 1. Durably persist in Outbox keyed by attempt.id BEFORE touching network
    await this.safeEnqueueAttempt(attempt, 'syncing');

    const initialPending = Math.max(1, await this.getPendingCount());
    this.emitStatus({
      attemptId,
      state: 'syncing',
      pendingCount: initialPending,
      updatedAt: Date.now(),
    });

    // 2. If browser is explicitly offline, keep safely queued without burning a network attempt
    if (this.isBrowserOffline()) {
      await this.safeUpdateAttemptItem(attemptId, attempt, {
        status: 'pending',
        lastError: undefined,
      });
      const pendingCount = Math.max(1, await this.getPendingCount());
      const offlineStatus: AttemptSyncStatus = {
        attemptId,
        state: 'offline_saved',
        pendingCount,
        updatedAt: Date.now(),
      };
      this.emitStatus(offlineStatus);
      return offlineStatus;
    }

    // 3. Attempt cloud sync via RPC-first SupabaseSyncService
    try {
      const res = await supabaseSync.syncAttemptToCloud(attempt);
      if (res.ok) {
        await this.safeRemoveItem(attemptId);
        const pendingCount = await this.getPendingCount();
        const syncedStatus: AttemptSyncStatus = {
          attemptId,
          state: 'synced',
          pendingCount,
          updatedAt: Date.now(),
        };
        this.emitStatus(syncedStatus);
        return syncedStatus;
      }

      const errorText = res.error || 'Không thể đồng bộ kết quả lên máy chủ.';
      const isOfflineMode =
        this.isBrowserOffline() ||
        (!supabaseSync.isConnected() && /not initialized|offline/i.test(errorText));

      await this.safeMarkAttemptFailed(attemptId, attempt, isOfflineMode ? undefined : errorText, isOfflineMode ? 'pending' : 'failed');
      const pendingCount = Math.max(1, await this.getPendingCount());
      const failedStatus: AttemptSyncStatus = {
        attemptId,
        state: isOfflineMode ? 'offline_saved' : 'error',
        pendingCount,
        lastError: isOfflineMode ? undefined : errorText,
        updatedAt: Date.now(),
      };
      this.emitStatus(failedStatus);
      return failedStatus;
    } catch (err) {
      const errorText = err instanceof Error ? err.message : String(err);
      const offlineNow = this.isBrowserOffline();
      await this.safeMarkAttemptFailed(attemptId, attempt, offlineNow ? undefined : errorText, offlineNow ? 'pending' : 'failed');
      const pendingCount = Math.max(1, await this.getPendingCount());
      const errStatus: AttemptSyncStatus = {
        attemptId,
        state: offlineNow ? 'offline_saved' : 'error',
        pendingCount,
        lastError: offlineNow ? undefined : errorText,
        updatedAt: Date.now(),
      };
      this.emitStatus(errStatus);
      return errStatus;
    }
  }

  /**
   * User-triggered Retry for a specific attemptId (or all queued items)
   */
  public async retryAttempt(attemptId?: string): Promise<AttemptSyncStatus | null> {
    if (attemptId) {
      const existingInFlight = this.inFlightAttempts.get(attemptId);
      if (existingInFlight) {
        return existingInFlight;
      }

      const items = await this.safeGetQueue();
      const match = items.find((i) => i.id === attemptId && i.type === 'attempt');
      if (match) {
        return this.syncAttemptWithOutbox(match.payload as ExamAttempt);
      }

      const cached = this.statusByAttempt.get(attemptId);
      if (cached?.state === 'synced') {
        return cached;
      }
    }

    await this.drainQueue();
    return attemptId ? this.getAttemptStatus(attemptId) : null;
  }

  /**
   * Process all queued items sequentially with per-item isolation and in-flight dedupe
   */
  public async drainQueue(): Promise<void> {
    if (this.isProcessing) return;
    if (this.isBrowserOffline()) return;
    if (!supabaseSync.isConnected()) return;

    this.isProcessing = true;
    try {
      const queue = await this.safeGetQueue();
      for (const item of queue) {
        if (this.isBrowserOffline()) break;
        if (this.inFlightItemIds.has(item.id) || this.inFlightAttempts.has(item.id)) {
          continue;
        }

        if (item.type === 'attempt') {
          await this.syncAttemptWithOutbox(item.payload as ExamAttempt);
          continue;
        }

        this.inFlightItemIds.add(item.id);
        try {
          const success = await this.processNonAttemptItem(item);
          if (success) {
            await this.safeRemoveItem(item.id);
            console.log(`[OfflineSyncQueue] Successfully synced and removed item ${item.id}`);
          } else {
            await this.recordRetryFailure(item, 'Đồng bộ không thành công.');
          }
        } catch (itemErr) {
          const msg = itemErr instanceof Error ? itemErr.message : String(itemErr);
          console.warn(`[OfflineSyncQueue] Item ${item.id} failed during drain:`, msg);
          await this.recordRetryFailure(item, msg);
        } finally {
          this.inFlightItemIds.delete(item.id);
        }
      }
    } catch (err) {
      console.warn('[OfflineSyncQueue] Error draining sync queue:', err);
    } finally {
      this.isProcessing = false;
    }
  }

  private async recordRetryFailure(item: PendingSyncItem, errorMessage: string): Promise<void> {
    const nextItem: PendingSyncItem = {
      ...item,
      retries: (item.retries ?? 0) + 1,
      status: 'failed',
      lastError: errorMessage,
      updatedAt: Date.now(),
    };

    // Never silently delete exam submissions; only prune non-critical profile/exam after high retries
    if (item.type !== 'submission' && item.type !== 'attempt' && nextItem.retries > 8) {
      await this.safeRemoveItem(item.id);
      return;
    }

    try {
      await omniQuizDb.updatePendingSyncItem(nextItem);
    } catch {
      // Best-effort persistence
    }
  }

  private async processNonAttemptItem(item: PendingSyncItem): Promise<boolean> {
    switch (item.type) {
      case 'submission': {
        const payload = item.payload as {
          sessionId?: string;
          examId: string;
          answers: Record<string | number, unknown>;
          candidateName?: string;
          candidateSbd?: string;
        };
        let targetSessionId = payload.sessionId;
        if (!targetSessionId) {
          const started = await supabaseSync.startExamSession({
            examId: payload.examId,
            candidateName: payload.candidateName,
            candidateSbd: payload.candidateSbd,
          });
          if (!started.success || !started.data) return false;
          targetSessionId = started.data.session_id;
          // Persist generated sessionId immediately so any retry reuses the same server session
          payload.sessionId = targetSessionId;
          try {
            await omniQuizDb.updatePendingSyncItem({ ...item, payload });
          } catch {
            // Best-effort
          }
        }
        const res = await supabaseSync.submitExamViaRPC(targetSessionId, payload.answers);
        return res.success;
      }

      case 'profile': {
        const client = supabaseSync.getClient();
        if (!client) return false;
        const { id, exp, level, streakDays, totalAnswered, totalCorrect, rankTier } = item.payload;
        const { error } = await client
          .from('profiles')
          .update({
            exp,
            level,
            streak_days: streakDays,
            total_answered: totalAnswered,
            total_correct: totalCorrect,
            rank_tier: rankTier,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id);
        return !error;
      }

      case 'exam': {
        const client = supabaseSync.getClient();
        if (!client) return false;
        const { exam } = item.payload;
        const { error } = await client.from('exams').upsert({
          id: exam.id,
          title: exam.title,
          description: exam.description || '',
          duration_minutes: exam.durationMinutes || 45,
          total_questions: exam.questions?.length || 0,
        });
        return !error;
      }

      default:
        return true;
    }
  }

  private async safeGetQueue(): Promise<PendingSyncItem[]> {
    try {
      return await omniQuizDb.getPendingSyncQueue();
    } catch {
      return [];
    }
  }

  private async safeRemoveItem(id: string): Promise<void> {
    try {
      await omniQuizDb.removePendingSync(id);
    } catch {
      // Best-effort in headless/node test environments without IndexedDB
    }
  }

  private async safeEnqueueAttempt(
    attempt: ExamAttempt,
    status: 'pending' | 'syncing' | 'failed'
  ): Promise<void> {
    try {
      await omniQuizDb.enqueuePendingSync('attempt', attempt, attempt.id);
      const items = await omniQuizDb.getPendingSyncQueue();
      const existing = items.find((i) => i.id === attempt.id);
      if (existing) {
        await omniQuizDb.updatePendingSyncItem({
          ...existing,
          payload: attempt,
          status,
        });
      }
    } catch {
      // Best-effort in headless/node test environments without IndexedDB
    }
  }

  private async safeUpdateAttemptItem(
    attemptId: string,
    attempt: ExamAttempt,
    patch: Partial<PendingSyncItem>
  ): Promise<void> {
    try {
      const items = await omniQuizDb.getPendingSyncQueue();
      const existing = items.find((i) => i.id === attemptId);
      if (existing) {
        await omniQuizDb.updatePendingSyncItem({
          ...existing,
          payload: attempt,
          ...patch,
        });
      }
    } catch {
      // Best-effort
    }
  }

  private async safeMarkAttemptFailed(
    attemptId: string,
    attempt: ExamAttempt,
    lastError: string | undefined,
    status: 'pending' | 'failed'
  ): Promise<void> {
    try {
      const items = await omniQuizDb.getPendingSyncQueue();
      const existing = items.find((i) => i.id === attemptId);
      const nextRetries = status === 'failed' ? (existing?.retries ?? 0) + 1 : existing?.retries ?? 0;
      await omniQuizDb.updatePendingSyncItem({
        id: attemptId,
        type: 'attempt',
        payload: attempt,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        retries: nextRetries,
        status,
        lastError,
      });
    } catch {
      // Best-effort
    }
  }
}

export const offlineSyncQueue = new OfflineSyncQueue();
