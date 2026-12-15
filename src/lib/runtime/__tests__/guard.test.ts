import { describe, expect, it } from 'vitest';
import { AppError } from '@/lib/errors';
import { RuntimeGuard, type GuardConfig } from '@/lib/runtime/guard';

/**
 * §8 gate: the workspace lock is released, the sliding window limits, the daily
 * token ledger trips, and two failed resolves with the same signature open the
 * circuit — while a successful fix clears it again.
 */

const BASE_TIME = Date.UTC(2026, 5, 1, 12, 0, 0);

function makeGuard(overrides: Partial<GuardConfig> = {}, clock = { now: BASE_TIME }): RuntimeGuard {
  return new RuntimeGuard({
    isEnabled: () => true,
    dailyTokenLimit: () => 1_000_000,
    maxConcurrentRuns: () => 4,
    rateLimitPerHour: () => 20,
    resolveFailureLimit: () => 2,
    now: () => clock.now,
    ...overrides,
  });
}

function statusOf(run: () => void): { code: string; status: number } | 'NO_THROW' {
  try {
    run();
    return 'NO_THROW';
  } catch (err) {
    if (err instanceof AppError) return { code: err.code, status: err.status };
    return { code: 'OTHER', status: 0 };
  }
}

const request = (workspaceId: string, overrides: Partial<Parameters<RuntimeGuard['acquire']>[0]> = {}) => ({
  workspaceId,
  ip: '203.0.113.7',
  trigger: 'prompt' as const,
  projectId: 'p_test',
  ...overrides,
});

describe('RuntimeGuard — workspace lock', () => {
  it('rejects a second concurrent run in the same workspace with 409', () => {
    const guard = makeGuard();
    const lease = guard.acquire(request('w_1'));

    expect(statusOf(() => guard.acquire(request('w_1')))).toEqual({ code: 'CONFLICT', status: 409 });

    lease.release();
    const again = guard.acquire(request('w_1'));
    expect(again.workspaceId).toBe('w_1');
    expect(guard.snapshot().activeWorkspaces).toEqual(['w_1']);
    again.release();
  });

  it('releases the lock exactly once and never underflows', () => {
    const guard = makeGuard();
    const lease = guard.acquire(request('w_1'));
    lease.release();
    lease.release();
    expect(guard.snapshot().activeGlobalRuns).toBe(0);
    expect(guard.snapshot().activeWorkspaces).toEqual([]);
  });

  it('releases the lock when the run throws (finally path)', () => {
    const guard = makeGuard();
    expect(() => {
      const lease = guard.acquire(request('w_1'));
      try {
        throw new Error('run blew up');
      } finally {
        lease.release();
      }
    }).toThrow('run blew up');
    expect(guard.snapshot().activeGlobalRuns).toBe(0);
  });
});

describe('RuntimeGuard — global gates', () => {
  it('refuses every run when the global kill-switch is off (503)', () => {
    const guard = makeGuard({ isEnabled: () => false });
    expect(statusOf(() => guard.acquire(request('w_1')))).toEqual({
      code: 'GLOBAL_DISABLED',
      status: 503,
    });
  });

  it('trips on the daily token ledger (429)', () => {
    const guard = makeGuard({ dailyTokenLimit: () => 1000 });
    guard.acquire(request('w_1')).release();
    guard.recordUsage(1200);

    expect(statusOf(() => guard.acquire(request('w_2')))).toEqual({ code: 'RATE_LIMITED', status: 429 });
    expect(guard.snapshot().dailyTokens.tokens).toBe(1200);
  });

  it('caps global concurrency (429)', () => {
    const guard = makeGuard({ maxConcurrentRuns: () => 1 });
    const lease = guard.acquire(request('w_1'));

    expect(statusOf(() => guard.acquire(request('w_2')))).toEqual({ code: 'RATE_LIMITED', status: 429 });

    lease.release();
    const next = guard.acquire(request('w_2'));
    expect(next.workspaceId).toBe('w_2');
    next.release();
  });
});

describe('RuntimeGuard — IP sliding window', () => {
  it('allows 20 runs per hour and refuses the 21st (429)', () => {
    const clock = { now: BASE_TIME };
    const guard = makeGuard({}, clock);

    for (let index = 0; index < 20; index += 1) {
      const lease = guard.acquire(request('w_1'));
      lease.release();
    }
    expect(statusOf(() => guard.acquire(request('w_1')))).toEqual({ code: 'RATE_LIMITED', status: 429 });

    // An hour later the window has drained.
    clock.now = BASE_TIME + 61 * 60 * 1000;
    const after = guard.acquire(request('w_1'));
    expect(after.workspaceId).toBe('w_1');
    after.release();
  });

  it('tracks the window per (ip, workspace) pair', () => {
    const guard = makeGuard({ rateLimitPerHour: () => 1 });
    guard.acquire(request('w_1', { ip: '198.51.100.1' })).release();

    expect(statusOf(() => guard.acquire(request('w_1', { ip: '198.51.100.1' })))).toEqual({
      code: 'RATE_LIMITED',
      status: 429,
    });

    // A different IP is a different bucket, even on the same workspace.
    const otherIp = guard.acquire(request('w_1', { ip: '198.51.100.2' }));
    otherIp.release();
  });
});

describe('RuntimeGuard — resolve signature circuit', () => {
  it('opens after two consecutive failures for the same signature (409)', () => {
    const guard = makeGuard();
    const resolveRequest = (signature: string) =>
      request('w_1', { trigger: 'resolve', projectId: 'p_1', errorSignature: signature });

    // Failures are recorded by the control plane after the run.
    guard.acquire(resolveRequest('sig-a')).release();
    guard.recordResolveOutcome('p_1', 'sig-a', false);
    guard.acquire(resolveRequest('sig-a')).release();
    guard.recordResolveOutcome('p_1', 'sig-a', false);

    expect(statusOf(() => guard.acquire(resolveRequest('sig-a')))).toEqual({
      code: 'CONFLICT',
      status: 409,
    });

    // A different signature is unaffected.
    const other = guard.acquire(resolveRequest('sig-b'));
    other.release();
  });

  it('clears the counter after a successful fix', () => {
    const guard = makeGuard();
    const resolveRequest = () => request('w_1', { trigger: 'resolve', projectId: 'p_1', errorSignature: 'sig-a' });

    guard.acquire(resolveRequest()).release();
    guard.recordResolveOutcome('p_1', 'sig-a', false);
    guard.acquire(resolveRequest()).release();
    guard.recordResolveOutcome('p_1', 'sig-a', false);
    expect(statusOf(() => guard.acquire(resolveRequest()))).toEqual({ code: 'CONFLICT', status: 409 });

    guard.recordResolveOutcome('p_1', 'sig-a', true);
    const retry = guard.acquire(resolveRequest());
    retry.release();
    expect(guard.snapshot().resolveFailures).toEqual({});
  });

  it('ignores signature state for prompt runs', () => {
    const guard = makeGuard();
    guard.recordResolveOutcome('p_1', 'sig-a', false);
    guard.recordResolveOutcome('p_1', 'sig-a', false);
    const lease = guard.acquire(request('w_1', { trigger: 'prompt', projectId: 'p_1' }));
    lease.release();
  });

  it('a success between two failures keeps the counter below the threshold (M3 clear)', () => {
    const guard = makeGuard();
    const resolveRequest = () =>
      request('w_1', { trigger: 'resolve', projectId: 'p_1', errorSignature: 'sig-a' });

    guard.acquire(resolveRequest()).release();
    guard.recordResolveOutcome('p_1', 'sig-a', false); // 1 failure
    guard.acquire(resolveRequest()).release();
    guard.recordResolveOutcome('p_1', 'sig-a', true); // cleared by the successful fix
    guard.acquire(resolveRequest()).release();
    guard.recordResolveOutcome('p_1', 'sig-a', false); // 1 failure again — not the third

    // Without the clear this call would be the third consecutive failure -> 409.
    const retry = guard.acquire(resolveRequest());
    retry.release();
    expect(guard.snapshot().resolveFailures['p_1|sig-a']).toBe(1);
  });

  it('keeps the resolve counter per project', () => {
    const guard = makeGuard();
    guard.recordResolveOutcome('p_1', 'sig-a', false);
    guard.recordResolveOutcome('p_1', 'sig-a', false);

    expect(
      statusOf(() =>
        guard.acquire(request('w_1', { trigger: 'resolve', projectId: 'p_1', errorSignature: 'sig-a' })),
      ),
    ).toEqual({ code: 'CONFLICT', status: 409 });

    // Same signature on another project is untouched.
    const other = guard.acquire(
      request('w_2', { trigger: 'resolve', projectId: 'p_2', errorSignature: 'sig-a' }),
    );
    other.release();
  });
});
