/**
 * src/features/multiplayer/room-service.ts - Realtime Multiplayer PIN 6-digit Room Service
 * Manages Room Host, Candidate Lobby, Presence sync, Broadcast Start/Stop, F5 Reconnect,
 * and Live Leaderboard without duplicate presence or channel leaks.
 */

import type { Exam, RoomParticipant, RoomSession } from '../../shared/types';
import {
  supabaseSync,
  isValidRoomPin,
  type RoomUpdatePayload,
} from '../../shared/db/supabase';

export interface RoomCallbacks {
  onParticipantListChange: (participants: RoomParticipant[]) => void;
  onExamStarted: (exam: Exam) => void;
  onLeaderboardUpdate: (ranked: RoomParticipant[]) => void;
  onConnectionStatusChange?: (status: string) => void;
}

interface PersistedRoomIdentity {
  pin: string;
  participantId: string;
  name: string;
  isHost: boolean;
  hostId: string;
  examId?: string;
  examTitle?: string;
}

const IDENTITY_STORAGE_PREFIX = 'omniquiz_room_identity_';

export class MultiplayerRoomService {
  private currentSession: RoomSession | null = null;
  private currentParticipant: RoomParticipant | null = null;
  private isHost: boolean = false;
  private callbacks: RoomCallbacks | null = null;
  private unloadHandler: (() => void) | null = null;

  constructor() {}

  private getIdentityKey(pin: string): string {
    return `${IDENTITY_STORAGE_PREFIX}${pin}`;
  }

  private saveIdentity(identity: PersistedRoomIdentity): void {
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(this.getIdentityKey(identity.pin), JSON.stringify(identity));
      }
    } catch {
      // Best-effort session persistence
    }
  }

  private loadIdentity(pin: string): PersistedRoomIdentity | null {
    try {
      if (typeof sessionStorage === 'undefined') return null;
      const raw = sessionStorage.getItem(this.getIdentityKey(pin));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PersistedRoomIdentity>;
      if (
        parsed &&
        parsed.pin === pin &&
        typeof parsed.participantId === 'string' &&
        typeof parsed.name === 'string'
      ) {
        return {
          pin: parsed.pin,
          participantId: parsed.participantId,
          name: parsed.name,
          isHost: Boolean(parsed.isHost),
          hostId: typeof parsed.hostId === 'string' ? parsed.hostId : '',
          examId: parsed.examId,
          examTitle: parsed.examTitle,
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  private clearIdentity(pin: string): void {
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(this.getIdentityKey(pin));
      }
    } catch {
      // Best-effort cleanup
    }
  }

  private attachUnloadCleanup(): void {
    if (typeof window === 'undefined' || this.unloadHandler) return;
    // Disconnect channel on page unload/refresh while keeping sessionStorage identity for F5 reconnect
    this.unloadHandler = () => {
      supabaseSync.leaveRoom();
    };
    window.addEventListener('pagehide', this.unloadHandler);
    window.addEventListener('beforeunload', this.unloadHandler);
  }

  private detachUnloadCleanup(): void {
    if (typeof window === 'undefined' || !this.unloadHandler) return;
    window.removeEventListener('pagehide', this.unloadHandler);
    window.removeEventListener('beforeunload', this.unloadHandler);
    this.unloadHandler = null;
  }

  /**
   * Generate secure 6-digit random PIN
   */
  public generatePin(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  /**
   * Host creates a new online room
   */
  public async createRoom(
    hostName: string,
    exam: Exam,
    callbacks: RoomCallbacks
  ): Promise<string> {
    this.leaveRoom();

    const pin = this.generatePin();
    this.isHost = true;
    this.callbacks = callbacks;

    const authUid = supabaseSync.getCurrentUserId();
    const hostId = authUid || `host_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    const hostParticipant: RoomParticipant = {
      id: hostId,
      name: `${hostName} (Giáo viên / Host)`,
      joinedAt: Date.now(),
      progress: 0,
      currentQuestion: 0,
      submitted: false,
    };
    this.currentParticipant = hostParticipant;

    this.currentSession = {
      pin,
      hostId,
      hostName,
      examId: exam.id,
      examTitle: exam.title,
      status: 'waiting',
      createdAt: new Date().toISOString(),
      questions: exam.questions,
      participants: {
        [hostParticipant.id]: hostParticipant,
      },
    };

    this.saveIdentity({
      pin,
      participantId: hostId,
      name: hostName,
      isHost: true,
      hostId,
      examId: exam.id,
      examTitle: exam.title,
    });

    await supabaseSync.registerRoomSession({
      pin,
      hostId,
      hostName,
      examId: exam.id,
      examTitle: exam.title,
      status: 'waiting',
    });

    this.attachUnloadCleanup();

    // Connect Supabase Realtime channel (pass both action and payload)
    supabaseSync.joinRealtimeRoom(
      pin,
      hostParticipant,
      (update) => this.handleRoomUpdate(update),
      (action, payload) => this.handleHostAction(action, payload),
      {
        onStatusChange: (status) => this.callbacks?.onConnectionStatusChange?.(status),
      }
    );

    return pin;
  }

  /**
   * Candidate joins an existing room by 6-digit PIN.
   * Reuses saved sessionStorage identity on F5 reload so presence is never duplicated.
   */
  public async joinRoom(
    pin: string,
    candidateName: string,
    callbacks: RoomCallbacks
  ): Promise<boolean> {
    const cleanPin = pin.trim();
    if (!isValidRoomPin(cleanPin)) {
      return false;
    }

    // Leave any previous room channel before joining a new one
    supabaseSync.leaveRoom();
    this.detachUnloadCleanup();

    const saved = this.loadIdentity(cleanPin);
    const authUid = supabaseSync.getCurrentUserId();
    const stableId =
      authUid ||
      (saved && !saved.isHost ? saved.participantId : null) ||
      `cand_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    this.isHost = false;
    this.callbacks = callbacks;

    const participant: RoomParticipant = {
      id: stableId,
      name: candidateName,
      joinedAt: Date.now(),
      progress: 0,
      currentQuestion: 0,
      submitted: false,
    };
    this.currentParticipant = participant;

    // Initialize candidate RoomSession so presence/progress updates are never dropped
    this.currentSession = {
      pin: cleanPin,
      hostId: saved?.hostId || '',
      hostName: '',
      examId: saved?.examId || '',
      examTitle: saved?.examTitle || '',
      status: 'waiting',
      createdAt: new Date().toISOString(),
      participants: {
        [participant.id]: participant,
      },
    };

    const channel = supabaseSync.joinRealtimeRoom(
      cleanPin,
      participant,
      (update) => this.handleRoomUpdate(update),
      (action, payload) => this.handleHostAction(action, payload),
      {
        onStatusChange: (status) => this.callbacks?.onConnectionStatusChange?.(status),
      }
    );

    if (!channel) {
      this.currentSession = null;
      this.currentParticipant = null;
      return false;
    }

    this.saveIdentity({
      pin: cleanPin,
      participantId: stableId,
      name: candidateName,
      isHost: false,
      hostId: saved?.hostId || '',
      examId: saved?.examId,
      examTitle: saved?.examTitle,
    });

    this.attachUnloadCleanup();
    return true;
  }

  /**
   * Reconnect after F5 refresh or brief network drop using persisted identity & role.
   */
  public async reconnectRoom(
    pin: string,
    exam: Exam | null,
    callbacks: RoomCallbacks
  ): Promise<boolean> {
    const cleanPin = pin.trim();
    if (!isValidRoomPin(cleanPin)) return false;

    const saved = this.loadIdentity(cleanPin);
    if (!saved) return false;

    supabaseSync.leaveRoom();
    this.detachUnloadCleanup();

    this.isHost = saved.isHost;
    this.callbacks = callbacks;

    const authUid = supabaseSync.getCurrentUserId();
    const stableId = authUid || saved.participantId;
    const displayName = saved.isHost ? `${saved.name} (Giáo viên / Host)` : saved.name;

    const participant: RoomParticipant = {
      id: stableId,
      name: displayName,
      joinedAt: Date.now(),
      progress: 0,
      currentQuestion: 0,
      submitted: false,
    };
    this.currentParticipant = participant;

    this.currentSession = {
      pin: cleanPin,
      hostId: saved.isHost ? stableId : saved.hostId,
      hostName: saved.isHost ? saved.name : '',
      examId: exam?.id || saved.examId || '',
      examTitle: exam?.title || saved.examTitle || '',
      status: 'waiting',
      createdAt: new Date().toISOString(),
      questions: exam?.questions,
      participants: {
        [participant.id]: participant,
      },
    };

    const channel = supabaseSync.joinRealtimeRoom(
      cleanPin,
      participant,
      (update) => this.handleRoomUpdate(update),
      (action, payload) => this.handleHostAction(action, payload),
      {
        onStatusChange: (status) => this.callbacks?.onConnectionStatusChange?.(status),
      }
    );

    if (!channel) {
      this.currentSession = null;
      this.currentParticipant = null;
      this.isHost = false;
      return false;
    }

    this.attachUnloadCleanup();
    return true;
  }

  /**
   * Host starts exam for all connected candidates simultaneously
   */
  public async startExamForRoom(exam: Exam): Promise<void> {
    if (!this.isHost || !this.currentSession) return;
    this.currentSession.status = 'in_progress';
    this.currentSession.startedAt = new Date().toISOString();

    await supabaseSync.broadcastHostAction(
      this.currentSession.pin,
      'START_EXAM',
      {
        exam,
        startedAt: this.currentSession.startedAt,
      },
      this.currentSession.hostId
    );
  }

  /**
   * Candidate submits answer / updates progress
   */
  public async reportProgress(progressPercent: number, currentQuestion: number): Promise<void> {
    if (!this.currentParticipant) return;
    this.currentParticipant.progress = progressPercent;
    this.currentParticipant.currentQuestion = currentQuestion;

    await supabaseSync.broadcastProgress(this.currentParticipant);
  }

  /**
   * Candidate submits final score to leaderboard (idempotent: prevents duplicate/regressive overwrites)
   */
  public async submitScore(score: number): Promise<void> {
    if (!this.currentParticipant) return;
    if (this.currentParticipant.submitted) return;

    this.currentParticipant.score = score;
    this.currentParticipant.progress = 100;
    this.currentParticipant.submitted = true;
    this.currentParticipant.submittedAt = Date.now();

    await supabaseSync.broadcastProgress(this.currentParticipant);
  }

  /**
   * Rank participants by score (highest first), then fastest completion.
   * Excludes host strictly by authoritative hostId (falling back to name check only when hostId unknown).
   */
  public getRankedLeaderboard(): RoomParticipant[] {
    if (!this.currentSession) return [];

    const hostId = this.currentSession.hostId;
    const list = Object.values(this.currentSession.participants).filter((p) => {
      if (hostId) {
        return p.id !== hostId;
      }
      return !p.name.includes('(Giáo viên / Host)');
    });

    return list.sort((a, b) => {
      const scoreA = a.score ?? 0;
      const scoreB = b.score ?? 0;
      if (scoreB !== scoreA) return scoreB - scoreA;
      const timeA = a.submittedAt ?? Number.MAX_SAFE_INTEGER;
      const timeB = b.submittedAt ?? Number.MAX_SAFE_INTEGER;
      return timeA - timeB;
    });
  }

  /**
   * Explicitly leave room, clean up channel, unload listeners, and persisted room identity.
   */
  public leaveRoom(): void {
    const activePin = this.currentSession?.pin;
    this.detachUnloadCleanup();
    supabaseSync.leaveRoom();
    if (activePin) {
      this.clearIdentity(activePin);
    }
    this.currentSession = null;
    this.currentParticipant = null;
    this.isHost = false;
  }

  private handleRoomUpdate(update: RoomUpdatePayload): void {
    if (!this.currentSession) return;

    if (update.participants) {
      if (update.isPresenceSnapshot) {
        // Reconcile against authoritative presence snapshot: prune departed members while retaining live progress/scores
        const prev = this.currentSession.participants;
        const reconciled: Record<string, RoomParticipant> = {};
        for (const [key, incoming] of Object.entries(update.participants)) {
          const prior = prev[key];
          reconciled[key] = prior
            ? {
                ...incoming,
                progress: Math.max(prior.progress ?? 0, incoming.progress ?? 0),
                currentQuestion: Math.max(prior.currentQuestion ?? 0, incoming.currentQuestion ?? 0),
                score: prior.submitted ? prior.score : incoming.score ?? prior.score,
                submitted: Boolean(prior.submitted || incoming.submitted),
                submittedAt: prior.submittedAt ?? incoming.submittedAt,
              }
            : incoming;
        }
        this.currentSession.participants = reconciled;
      } else {
        // Incremental progress broadcast update
        const next = { ...this.currentSession.participants };
        for (const [key, incoming] of Object.entries(update.participants)) {
          const prior = next[key];
          next[key] = prior?.submitted
            ? {
                ...incoming,
                score: prior.score,
                submitted: true,
                submittedAt: prior.submittedAt,
              }
            : incoming;
        }
        this.currentSession.participants = next;
      }
    }

    const participantList = Object.values(this.currentSession.participants);
    this.callbacks?.onParticipantListChange(participantList);
    this.callbacks?.onLeaderboardUpdate(this.getRankedLeaderboard());
  }

  private handleHostAction(action: string, payload?: unknown): void {
    if (action === 'START_EXAM') {
      const data = payload as { exam: Exam };
      if (data?.exam) {
        if (this.currentSession) {
          this.currentSession.status = 'in_progress';
        }
        this.callbacks?.onExamStarted(data.exam);
      }
    }
  }
}

export const multiplayerRoomService = new MultiplayerRoomService();
