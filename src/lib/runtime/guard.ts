import { AppError } from '@/lib/errors';
import {
  globalDailyTokenLimit,
  globalMaxConcurrentRuns,
  isGlobalLlmEnabled,
  publicRemixRateLimitPerHour,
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

/* -------------------------------------------------------------------------- */
/* Stage 1.5 §D6 / S15-08: Public Remix CSRF + IP Rate Limiter                */
/* -------------------------------------------------------------------------- */

/**
 * Extract the best available client IP from reverse-proxy headers.
 * Behind Caddy (`Caddyfile`), `x-forwarded-for` carries the real visitor IP.
 */
export function extractClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first && first.length > 0) return first;
  }
  const real = req.headers.get('x-real-ip');
  if (real && real.trim().length > 0) return real.trim();
  return 'unknown';
}

function parseOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function expectedRequestOrigin(req: Request): string | null {
  const reqUrl = (() => {
    try {
      return new URL(req.url);
    } catch {
      return null;
    }
  })();

  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto =
    forwardedProto === 'http' || forwardedProto === 'https'
      ? forwardedProto
      : reqUrl
        ? reqUrl.protocol.replace(/:$/, '').toLowerCase()
        : '';

  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || req.headers.get('host')?.trim() || reqUrl?.host || '';

  if (!proto || !host) return null;
  return parseOrigin(`${proto}://${host}`);
}

export type SameOriginCheck = { ok: true; origin: string } | { ok: false; reason: string };

/**
 * Same-origin CSRF check for anonymous state-changing endpoints (§D6).
 *
 * Checks `Origin` first; falls back to `Referer` only when `Origin` is absent.
 * Requests with neither header, with `Origin: null` (e.g. sandboxed iframe), or
 * with a mismatched origin are rejected.
 */
export function verifySameOrigin(req: Request): SameOriginCheck {
  const expected = expectedRequestOrigin(req);
  if (!expected) {
    return { ok: false, reason: 'could not determine target request origin' };
  }

  const originHeader = req.headers.get('origin');
  if (originHeader !== null && originHeader.trim().length > 0) {
    const actual = parseOrigin(originHeader);
    if (!actual) {
      return { ok: false, reason: 'invalid or opaque Origin header' };
    }
    if (actual !== expected) {
      return { ok: false, reason: `cross-origin Origin header (${actual} !== ${expected})` };
    }
    return { ok: true, origin: actual };
  }

  const refererHeader = req.headers.get('referer');
  if (refererHeader !== null && refererHeader.trim().length > 0) {
    const actual = parseOrigin(refererHeader);
    if (!actual) {
      return { ok: false, reason: 'invalid Referer header' };
    }
    if (actual !== expected) {
      return { ok: false, reason: `cross-origin Referer header (${actual} !== ${expected})` };
    }
    return { ok: true, origin: actual };
  }

  return { ok: false, reason: 'missing Origin and Referer headers' };
}

/** Throws `403 FORBIDDEN` when the request fails the same-origin CSRF check. */
export function assertSameOrigin(req: Request): void {
  const check = verifySameOrigin(req);
  if (!check.ok) {
    throw new AppError(
      'FORBIDDEN',
      `Cross-site request rejected: ${check.reason}.`,
    );
  }
}

export type IpRateLimiterConfig = {
  limitPerHour: () => number;
  now: () => number;
  /** What the refusal message calls the operation (e.g. `remix`, `data write`). */
  label: string;
};

/**
 * Synchronous sliding-window per-IP rate limiter (1-hour window).
 *
 * Used by anonymous public write endpoints (`POST /api/public/publications/[slug]/remix`,
 * frozen contract §D6: 20 requests/hour per IP) and by every project-data write
 * (frozen contract §T1-D6: 60 writes/hour per IP).
 */
export class SlidingWindowIpLimiter {
  private readonly config: IpRateLimiterConfig;
  private readonly buckets = new Map<string, number[]>();

  constructor(config: Partial<IpRateLimiterConfig> = {}) {
    this.config = {
      limitPerHour: config.limitPerHour ?? publicRemixRateLimitPerHour,
      now: config.now ?? (() => Date.now()),
      label: config.label ?? 'remix',
    };
  }

  /** Consumes one slot for `ip` or throws `429 RATE_LIMITED`. */
  consume(ip: string): void {
    const key = ip.trim() || 'unknown';
    const now = this.config.now();
    const existing = this.buckets.get(key) ?? [];
    const fresh = existing.filter((timestamp) => now - timestamp < HOUR_MS);
    const limit = this.config.limitPerHour();
    if (fresh.length >= limit) {
      this.buckets.set(key, fresh);
      throw new AppError(
        'RATE_LIMITED',
        `Too many ${this.config.label} requests from this IP: ${fresh.length} in the last hour (limit ${limit}).`,
      );
    }
    fresh.push(now);
    this.buckets.set(key, fresh);
  }

  /** Number of active hits for one IP inside the current 1-hour window. */
  count(ip: string): number {
    const key = ip.trim() || 'unknown';
    const now = this.config.now();
    const existing = this.buckets.get(key) ?? [];
    const fresh = existing.filter((timestamp) => now - timestamp < HOUR_MS);
    if (fresh.length === 0) this.buckets.delete(key);
    else if (fresh.length !== existing.length) this.buckets.set(key, fresh);
    return fresh.length;
  }

  /** Test hook: clear every IP bucket. */
  reset(): void {
    this.buckets.clear();
  }
}

/** Process-wide public remix IP limiter (20/hour per IP, §D6). */
export const publicRemixGuard = new SlidingWindowIpLimiter({
  limitPerHour: publicRemixRateLimitPerHour,
});

/* -------------------------------------------------------------------------- */
/* Tier 1 §T1-D6: project-data write CSRF + IP rate limiter (60 writes/hour)   */
/* -------------------------------------------------------------------------- */

/**
 * Frozen contract §T1-D6 — every `POST` / `PATCH` / `DELETE` against
 * `/api/projects/:id/data/**` or `/api/public/publications/:slug/data/**` spends
 * one slot of this budget per client IP, one hour wide.
 *
 * The number is a contract constant, not a tunable: unlike `RUN_RATE_LIMIT_PER_HOUR`
 * there is no environment variable behind it, so no deployment can widen §T1-D5's
 * abuse ceiling by accident. A test that needs a different budget constructs its
 * own `SlidingWindowIpLimiter`.
 */
export const DATA_WRITE_RATE_LIMIT_PER_HOUR = 60;

/** Process-wide project-data write limiter (60/hour per IP, §T1-D6). */
export const dataWriteGuard = new SlidingWindowIpLimiter({
  limitPerHour: () => DATA_WRITE_RATE_LIMIT_PER_HOUR,
  label: 'data write',
});

/**
 * The two defenses §T1-D6 requires on a data write, in the order that makes them
 * add up:
 *
 *   1. same-origin `Origin` / `Referer` check — a forged cross-site write is
 *      refused with `403` **before** it can spend IP budget, so an attacker
 *      cannot burn a victim's hourly allowance from another site;
 *   2. per-IP sliding window — `429` once 60 writes have been accepted in the
 *      last hour.
 *
 * Callers run this before any database work: a rejected write never opens a
 * transaction.
 */
export function guardDataWrite(req: Request): void {
  assertSameOrigin(req);
  dataWriteGuard.consume(extractClientIp(req));
}
