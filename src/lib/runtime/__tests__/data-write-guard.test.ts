import { beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '@/lib/errors';
import { DATA_WRITE_RATE_LIMIT_PER_HOUR, dataWriteGuard, guardDataWrite } from '../guard';

/**
 * §T1-D6 — the two defenses every project-data write passes through, in the
 * order that makes them add up: same-origin CSRF first (403), then the per-IP
 * sliding window (429).
 *
 * What is pinned here is the ordering property, because it is the one that is
 * easy to lose in a refactor and impossible to notice afterwards: if the limiter
 * ran first, a cross-site attacker could spend a victim's hourly write budget
 * from another origin with 60 forged requests that were never going to succeed.
 */

const ORIGIN = 'http://127.0.0.1:3000';

function write(ip = '203.0.113.7', headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/projects/p_1/data/todos`, {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: ORIGIN,
      'x-forwarded-for': ip,
      'content-type': 'application/json',
      ...headers,
    },
    body: '{"data":{"a":1}}',
  });
}

function outcome(fn: () => void): { code?: string; status?: number; message?: string } {
  try {
    fn();
    return {};
  } catch (err) {
    if (err instanceof AppError) return { code: err.code, status: err.status, message: err.message };
    throw err;
  }
}

describe('guardDataWrite — same-origin CSRF comes first (§T1-D6)', () => {
  beforeEach(() => {
    dataWriteGuard.reset();
  });

  it('accepts a matching Origin', () => {
    expect(outcome(() => guardDataWrite(write()))).toEqual({});
  });

  it('accepts a matching Referer when Origin is absent', () => {
    const req = new Request(`${ORIGIN}/api/projects/p_1/data/todos`, {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', referer: `${ORIGIN}/?p=p_1` },
    });
    expect(outcome(() => guardDataWrite(req))).toEqual({});
  });

  it('rejects a cross-site Origin with 403 FORBIDDEN', () => {
    const result = outcome(() => guardDataWrite(write('203.0.113.7', { origin: 'https://evil.example' })));
    expect(result.code).toBe('FORBIDDEN');
    expect(result.status).toBe(403);
  });

  it('rejects a cross-site Referer with 403', () => {
    const req = new Request(`${ORIGIN}/api/projects/p_1/data/todos`, {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', referer: 'https://evil.example/form' },
    });
    expect(outcome(() => guardDataWrite(req)).code).toBe('FORBIDDEN');
  });

  it('rejects a request with neither header (curl without Origin/Referer)', () => {
    const req = new Request(`${ORIGIN}/api/projects/p_1/data/todos`, {
      method: 'POST',
      headers: { host: '127.0.0.1:3000' },
    });
    expect(outcome(() => guardDataWrite(req)).code).toBe('FORBIDDEN');
  });

  it('rejects an opaque Origin: null (sandboxed frame)', () => {
    expect(
      outcome(() => guardDataWrite(write('203.0.113.7', { origin: 'null' }))).code,
    ).toBe('FORBIDDEN');
  });

  it('does not spend IP quota on a rejected cross-site write', () => {
    for (let i = 0; i < 30; i += 1) {
      expect(
        outcome(() => guardDataWrite(write('203.0.113.7', { origin: 'https://evil.example' }))).code,
      ).toBe('FORBIDDEN');
    }
    // 60 legitimate writes must still fit: the forged ones never reached the bucket.
    for (let i = 0; i < DATA_WRITE_RATE_LIMIT_PER_HOUR; i += 1) {
      expect(outcome(() => guardDataWrite(write()))).toEqual({});
    }
    expect(outcome(() => guardDataWrite(write())).code).toBe('RATE_LIMITED');
  });
});

describe('guardDataWrite — 60 writes per IP per hour (§T1-D6)', () => {
  beforeEach(() => {
    dataWriteGuard.reset();
  });

  it('is 60, not a tunable', () => {
    expect(DATA_WRITE_RATE_LIMIT_PER_HOUR).toBe(60);
  });

  it('accepts exactly 60 and refuses the 61st with 429 RATE_LIMITED', () => {
    for (let i = 1; i <= 60; i += 1) {
      expect(outcome(() => guardDataWrite(write()))).toEqual({});
      expect(dataWriteGuard.count('203.0.113.7')).toBe(i);
    }
    const refused = outcome(() => guardDataWrite(write()));
    expect(refused.code).toBe('RATE_LIMITED');
    expect(refused.status).toBe(429);
    // A refused write is not counted.
    expect(dataWriteGuard.count('203.0.113.7')).toBe(60);
  });

  it('keeps the budget per IP', () => {
    for (let i = 0; i < DATA_WRITE_RATE_LIMIT_PER_HOUR; i += 1) {
      guardDataWrite(write('198.51.100.1'));
    }
    expect(outcome(() => guardDataWrite(write('198.51.100.1'))).code).toBe('RATE_LIMITED');
    expect(outcome(() => guardDataWrite(write('198.51.100.2')))).toEqual({});
  });

  it('still answers 403 — not 429 — for a cross-site write once the budget is spent', () => {
    for (let i = 0; i < DATA_WRITE_RATE_LIMIT_PER_HOUR; i += 1) {
      guardDataWrite(write());
    }
    expect(
      outcome(() => guardDataWrite(write('203.0.113.7', { origin: 'https://evil.example' }))).code,
    ).toBe('FORBIDDEN');
  });
});
