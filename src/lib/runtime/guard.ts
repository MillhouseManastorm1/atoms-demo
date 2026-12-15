import { AppError } from '@/lib/errors';
import {
  globalDailyTokenLimit,
  globalMaxConcurrentRuns,
  isGlobalLlmEnabled,
  resolveFailureThreshold,
  runRateLimitPerHour,
} from '@/lib/env';
import type { RunTrigger } from './types';

/**
 * Run-admission guard (supplementary plan §7.2).
 *
 * Every check runs synchronously inside `acquire()` so that "look then take" is
 * atomic: JavaScript cannot interleave another request between the read of
 * `activeWorkspaces` and the write that follows it. The lease returned by
 * `acquire()` must be released in a `finally` block — it is the only thing that
 * keeps the counters honest when a run throws, times out or is aborted.
 *
 * Check order is contract, not preference: the global kill-switch first (cheap,
 * absolute), then the money ceiling, then concurrency, then the workspace lock,
 * then the per-IP window, and the resolve signature circuit last.
 */

export type GuardConfig = {
  isEnabled: () => boolean;
  dailyTokenLimit: () => number;
  maxConcurrentRuns: () => number;
  rateLimitPerHour: () => number;
  resolveFailureLimit: () => number;
  now: () => number;
};

const HOUR_MS = 60 * 60 * 1000;

export const defaultGuardConfig = (): GuardConfig => ({
  isEnabled: isGlobalLlmEnabled,
  dailyTokenLimit: globalDailyTokenLimit,
  maxConcurrentRuns: globalMaxConcurrentRuns,
  rateLimitPerHour: runRateLimitPerHour,
  resolveFailureLimit: resolveFailureThreshold,
  now: () => Date.now(),
});

export type AcquireRequest = {
  workspaceId: string;
  /** Client IP, or 'unknown' when the transport exposes none. */
  ip: string;
  trigger: RunTrigger;
  projectId: string;
  /** Required for `resolve`: the server-computed signature of the error. */
  errorSignature?: string;
};

export type GuardLease = {
  readonly workspaceId: string;
  release: () => void;
};

export type GuardSnapshot = {
  activeGlobalRuns: number;
  activeWorkspaces: string[];
  dailyTokens: { day: string; tokens: number };
  rateBuckets: number;
  resolveFailures: Record<string, number>;
};

function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

export class RuntimeGuard {
  private readonly config: GuardConfig;
  private activeGlobalRuns = 0;
  private readonly activeWorkspaces = new Set<string>();
  private day = utcDay(Date.now());
  private dailyTokens = 0;
  /** `${ip}|${workspaceId}` -> timestamps inside the last hour. */
  private readonly rateBuckets = new Map<string, number[]>();
  /** `${projectId}|${signature}` -> consecutive failed resolve attempts. */
  private readonly resolveFailures = new Map<string, number>();
  /** `${projectId}|${signature}` pairs that have been attempted at least once. */
  private readonly resolveAttempted = new Set<string>();

  constructor(config: Partial<GuardConfig> = {}) {
    this.config = { ...defaultGuardConfig(), ...config };
  }

  /**
   * Throws the contract AppError when the run may not start. Never awaits, so
   * two concurrent calls cannot both observe a free slot.
   */
  acquire(request: AcquireRequest): GuardLease {
    const now = this.config.now();

    // 1. Global kill-switch.
    if (!this.config.isEnabled()) {
      throw new AppError(
        'GLOBAL_DISABLED',
        'Global kill-switch is on (GLOBAL_LLM_ENABLED=0); runs are disabled.',
      );
    }

    // 2. Daily UTC token ledger.
    this.rollDay(now);
    const limit = this.config.dailyTokenLimit();
    if (this.dailyTokens >= limit) {
      throw new AppError(
        'RATE_LIMITED',
        `Daily token budget exhausted (${this.dailyTokens}/${limit} tokens since ${this.day} UTC).`,
      );
    }

    // 3. Global concurrency.
    const maxConcurrent = this.config.maxConcurrentRuns();
    if (this.activeGlobalRuns >= maxConcurrent) {
      throw new AppError(
        'RATE_LIMITED',
        `Global concurrency limit reached (${this.activeGlobalRuns}/${maxConcurrent} runs in flight).`,
      );
    }

    // 4. One run per workspace.
    if (this.activeWorkspaces.has(request.workspaceId)) {
      throw new AppError(
        'CONFLICT',
        'This workspace already has a run in progress. Wait for it to finish or press Stop.',
      );
    }

    // 5. Per-IP sliding window.
    const bucketKey = `${request.ip}|${request.workspaceId}`;
    const hits = this.pruneBucket(bucketKey, now);
    const rateLimit = this.config.rateLimitPerHour();
    if (hits.length >= rateLimit) {
      throw new AppError(
        'RATE_LIMITED',
        `Too many runs from this client: ${hits.length} in the last hour (limit ${rateLimit}).`,
      );
    }

    // 6. Resolve signature circuit (§7.2 #6, server-side only in M2).
    if (request.trigger === 'resolve' && request.errorSignature) {
      const key = `${request.projectId}|${request.errorSignature}`;
      const failures = this.resolveFailures.get(key) ?? 0;
      const threshold = this.config.resolveFailureLimit();
      if (failures >= threshold) {
        throw new AppError(
          'CONFLICT',
          `This error has already failed to resolve ${failures} times. Describe the intended fix manually instead.`,
        );
      }
    }

    // --- take the slot (still synchronous: no await above this line) ---
    this.activeGlobalRuns += 1;
    this.activeWorkspaces.add(request.workspaceId);
    hits.push(now);
    this.rateBuckets.set(bucketKey, hits);

    let released = false;
    return {
      workspaceId: request.workspaceId,
      release: () => {
        if (released) return;
        released = true;
        this.activeGlobalRuns = Math.max(0, this.activeGlobalRuns - 1);
        this.activeWorkspaces.delete(request.workspaceId);
      },
    };
  }

  /** Adds real usage to the daily ledger. Called once per completed LLM call. */
  recordUsage(tokens: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    this.rollDay(this.config.now());
    this.dailyTokens += Math.round(tokens);
  }

  /** §7.2 #6: a failed resolve counts up, a successful one clears the record. */
  recordResolveOutcome(projectId: string, signature: string | undefined, ok: boolean): void {
    if (!signature) return;
    const key = `${projectId}|${signature}`;
    if (ok) {
      this.resolveFailures.delete(key);
      this.resolveAttempted.delete(key);
      return;
    }
    this.resolveAttempted.add(key);
    this.resolveFailures.set(key, (this.resolveFailures.get(key) ?? 0) + 1);
  }

  /** Diagnostics for tests and for the run.started event. */
  snapshot(): GuardSnapshot {
    return {
      activeGlobalRuns: this.activeGlobalRuns,
      activeWorkspaces: [...this.activeWorkspaces],
      dailyTokens: { day: this.day, tokens: this.dailyTokens },
      rateBuckets: this.rateBuckets.size,
      resolveFailures: Object.fromEntries(this.resolveFailures),
    };
  }

  /** Test hook: forget every counter (never called from request handling). */
  reset(): void {
    this.activeGlobalRuns = 0;
    this.activeWorkspaces.clear();
    this.dailyTokens = 0;
    this.day = utcDay(this.config.now());
    this.rateBuckets.clear();
    this.resolveFailures.clear();
    this.resolveAttempted.clear();
  }

  private rollDay(now: number): void {
    const today = utcDay(now);
    if (today !== this.day) {
      this.day = today;
      this.dailyTokens = 0;
    }
  }

  private pruneBucket(key: string, now: number): number[] {
    const existing = this.rateBuckets.get(key) ?? [];
    const fresh = existing.filter((timestamp) => now - timestamp < HOUR_MS);
    if (fresh.length !== existing.length) this.rateBuckets.set(key, fresh);
    return fresh;
  }
}

/** Process-wide guard used by the run route. */
export const runtimeGuard = new RuntimeGuard();
