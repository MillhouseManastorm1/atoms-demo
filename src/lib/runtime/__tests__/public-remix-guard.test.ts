import { describe, expect, it } from 'vitest';
import { AppError } from '@/lib/errors';
import { formatRemixTitle } from '@/lib/db/publications';
import {
  assertSameOrigin,
  extractClientIp,
  SlidingWindowIpLimiter,
  verifySameOrigin,
} from '../guard';

function makeReq(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { method: 'POST', headers });
}

describe('extractClientIp (§S15-08)', () => {
  it('takes the first IP in x-forwarded-for', () => {
    const req = makeReq('http://119.28.7.15/api/public/publications/abc/remix', {
      'x-forwarded-for': '203.0.113.10, 10.0.0.1',
    });
    expect(extractClientIp(req)).toBe('203.0.113.10');
  });

  it('falls back to x-real-ip, then unknown', () => {
    expect(
      extractClientIp(makeReq('http://127.0.0.1:3000/x', { 'x-real-ip': '198.51.100.4' })),
    ).toBe('198.51.100.4');
    expect(extractClientIp(makeReq('http://127.0.0.1:3000/x'))).toBe('unknown');
  });
});

describe('verifySameOrigin / assertSameOrigin (§D6 CSRF defense)', () => {
  it('accepts matching Origin header', () => {
    const req = makeReq('http://119.28.7.15/api/public/publications/abc/remix', {
      host: '119.28.7.15',
      origin: 'http://119.28.7.15',
    });
    expect(verifySameOrigin(req)).toEqual({ ok: true, origin: 'http://119.28.7.15' });
    expect(() => assertSameOrigin(req)).not.toThrow();
  });

  it('normalises default ports (:80 on http, :443 on https) behind a proxy', () => {
    const req = makeReq('http://127.0.0.1:3000/api/public/publications/abc/remix', {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'demo.example.com:443',
      origin: 'https://demo.example.com',
    });
    expect(verifySameOrigin(req)).toEqual({ ok: true, origin: 'https://demo.example.com' });
  });

  it('falls back to same-origin Referer when Origin is omitted', () => {
    const req = makeReq('http://119.28.7.15/api/public/publications/abc/remix', {
      host: '119.28.7.15',
      referer: 'http://119.28.7.15/p/AbCdEfGhIjKlMnOp',
    });
    expect(verifySameOrigin(req)).toEqual({ ok: true, origin: 'http://119.28.7.15' });
  });

  it('rejects cross-origin Origin with 403 FORBIDDEN even if Referer matches', () => {
    const req = makeReq('http://119.28.7.15/api/public/publications/abc/remix', {
      host: '119.28.7.15',
      origin: 'https://evil.example',
      referer: 'http://119.28.7.15/p/AbCdEfGhIjKlMnOp',
    });
    expect(verifySameOrigin(req).ok).toBe(false);
    try {
      assertSameOrigin(req);
      expect.fail('expected assertSameOrigin to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('FORBIDDEN');
      expect((err as AppError).status).toBe(403);
    }
  });

  it('rejects opaque Origin: null (e.g. sandboxed iframe)', () => {
    const req = makeReq('http://119.28.7.15/api/public/publications/abc/remix', {
      host: '119.28.7.15',
      origin: 'null',
    });
    expect(verifySameOrigin(req).ok).toBe(false);
    expect(() => assertSameOrigin(req)).toThrow(AppError);
  });

  it('rejects cross-origin Referer when Origin is absent', () => {
    const req = makeReq('http://119.28.7.15/api/public/publications/abc/remix', {
      host: '119.28.7.15',
      referer: 'https://evil.example/steal',
    });
    expect(verifySameOrigin(req).ok).toBe(false);
  });

  it('rejects requests carrying neither Origin nor Referer', () => {
    const req = makeReq('http://119.28.7.15/api/public/publications/abc/remix', {
      host: '119.28.7.15',
    });
    expect(verifySameOrigin(req).ok).toBe(false);
    expect(() => assertSameOrigin(req)).toThrow(AppError);
  });
});

describe('SlidingWindowIpLimiter (§D6 20/h per IP)', () => {
  it('allows 20 requests within an hour and rejects the 21st with 429 RATE_LIMITED', () => {
    let clock = 1_700_000_000_000;
    const limiter = new SlidingWindowIpLimiter({ limitPerHour: () => 20, now: () => clock });

    for (let i = 0; i < 20; i += 1) {
      limiter.consume('203.0.113.5');
      clock += 1000;
    }
    expect(limiter.count('203.0.113.5')).toBe(20);

    try {
      limiter.consume('203.0.113.5');
      expect.fail('expected 21st hit to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('RATE_LIMITED');
      expect((err as AppError).status).toBe(429);
    }

    // Another IP still has its own independent 20/h budget.
    expect(() => limiter.consume('203.0.113.6')).not.toThrow();

    // After 1 hour passes from the oldest hit, one slot opens up again.
    clock = 1_700_000_000_000 + 60 * 60 * 1000 + 1;
    expect(() => limiter.consume('203.0.113.5')).not.toThrow();
    expect(limiter.count('203.0.113.5')).toBe(20);
  });
});

describe('formatRemixTitle', () => {
  it('appends " (remix)" and preserves the suffix within 120 chars', () => {
    expect(formatRemixTitle('Crewboard 2026')).toBe('Crewboard 2026 (remix)');
    expect(formatRemixTitle('   ')).toBe('Untitled App (remix)');

    const long = 'A'.repeat(150);
    const formatted = formatRemixTitle(long);
    expect(formatted.length).toBeLessThanOrEqual(120);
    expect(formatted.endsWith(' (remix)')).toBe(true);
  });
});
