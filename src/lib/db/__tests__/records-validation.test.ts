import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LIST_LIMIT,
  MAX_COLLECTIONS_PER_SCOPE,
  MAX_LIST_LIMIT,
  MAX_RECORD_DATA_BYTES,
  MAX_RECORDS_PER_SCOPE,
  assertRecordCollection,
  assertRecordId,
  isRecordCollection,
  mergeRecordData,
  normaliseRecordData,
  parseListLimit,
  parseRecordScope,
  readRecordDataBody,
  requireWorkspaceWriteScope,
  serializedByteLength,
} from '../records';
import { AppError } from '@/lib/errors';

/**
 * §T1-D5 / §T1-D3 — the policy of the data layer, pinned without a database.
 *
 * The end-to-end behaviour (real rows, real quotas under a row lock, real HTTP
 * status codes) is proven against a live PostgreSQL in
 * `records.integration.test.ts` and in `docs/evidence/tier1-02-*.log`. What these
 * tests protect is the part a later refactor can break silently while every
 * integration test still passes on the happy path: which collection names are
 * legal, what "16 KB" is measured on, what a PATCH means, how `limit` is
 * normalised, and the fact that a write can only ever be `preview`.
 */

/** `{"s":"…"}` — 6 bytes of prefix + payload + 2 bytes of suffix. */
function payloadOfSerializedSize(bytes: number): Record<string, unknown> {
  const payloadChars = bytes - 8;
  return { s: 'a'.repeat(payloadChars) };
}

describe('collection names (§T1-D5: /^[a-z0-9_-]{1,40}$/)', () => {
  it('accepts the legal shapes', () => {
    for (const name of ['todos', 'a', 'notes-2024_v2', '0', '_', '-', 'x'.repeat(40)]) {
      expect(isRecordCollection(name)).toBe(true);
      expect(assertRecordCollection(name)).toBe(name);
    }
  });

  it('rejects anything else with 400 BAD_REQUEST', () => {
    const illegal: unknown[] = [
      '',
      'Notes',
      'my notes',
      'a.b',
      'a/b',
      'x'.repeat(41),
      '备注',
      'a$',
      'todos; drop table',
      7,
      null,
      undefined,
      {},
      [],
    ];
    for (const value of illegal) {
      expect(isRecordCollection(value)).toBe(false);
      let thrown: unknown;
      try {
        assertRecordCollection(value);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(AppError);
      expect((thrown as AppError).code).toBe('BAD_REQUEST');
      expect((thrown as AppError).status).toBe(400);
    }
  });
});

describe('record ids', () => {
  it('accepts 1..120 characters', () => {
    expect(assertRecordId('rec_1')).toBe('rec_1');
    expect(assertRecordId('r'.repeat(120))).toBe('r'.repeat(120));
  });

  it('rejects empty, too long and non-string ids', () => {
    for (const value of ['', 'r'.repeat(121), 5, null]) {
      expect(() => assertRecordId(value)).toThrowError(AppError);
    }
  });
});

describe('record payload rules (§T1-D5)', () => {
  it('accepts a JSON plain object and returns the same object', () => {
    const data = { title: 'buy milk', done: false, nested: { n: [1, 2, 3] } };
    expect(normaliseRecordData(data)).toBe(data);
  });

  it('rejects arrays, scalars, null and class instances', () => {
    for (const value of [[], 'text', 42, true, null, undefined, new Date(), new Map()]) {
      expect(() => normaliseRecordData(value)).toThrowError(AppError);
    }
  });

  it('rejects the reserved keys the bridge also refuses', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const data = JSON.parse(`{"${key}":{"polluted":true}}`) as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(data, key)).toBe(true);
      expect(() => normaliseRecordData(data)).toThrowError(/reserved key/);
    }
    // and the Object.prototype is genuinely untouched afterwards
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('accepts exactly 16384 bytes and rejects 16385', () => {
    const atLimit = payloadOfSerializedSize(MAX_RECORD_DATA_BYTES);
    expect(serializedByteLength(atLimit)).toBe(MAX_RECORD_DATA_BYTES);
    expect(normaliseRecordData(atLimit)).toBe(atLimit);

    const overLimit = payloadOfSerializedSize(MAX_RECORD_DATA_BYTES + 1);
    expect(serializedByteLength(overLimit)).toBe(MAX_RECORD_DATA_BYTES + 1);
    let thrown: unknown;
    try {
      normaliseRecordData(overLimit);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('BAD_REQUEST');
    expect((thrown as AppError).details).toMatchObject({
      bytes: MAX_RECORD_DATA_BYTES + 1,
      limit: MAX_RECORD_DATA_BYTES,
    });
  });

  it('measures UTF-8 bytes, not characters', () => {
    // 8_192 two-byte characters serialise to 16_384 bytes, i.e. exactly at the
    // ceiling even though the string is only half that long.
    const twoByteChars = 'é'.repeat((MAX_RECORD_DATA_BYTES - 8) / 2);
    const data = { s: twoByteChars };
    expect(twoByteChars.length).toBe((MAX_RECORD_DATA_BYTES - 8) / 2);
    expect(serializedByteLength(data)).toBe(MAX_RECORD_DATA_BYTES);
    expect(normaliseRecordData(data)).toBe(data);

    const oneMoreChar = { s: `${twoByteChars}é` };
    expect(serializedByteLength(oneMoreChar)).toBe(MAX_RECORD_DATA_BYTES + 2);
    expect(() => normaliseRecordData(oneMoreChar)).toThrowError(AppError);
  });
});

describe('PATCH is a shallow merge', () => {
  it('keeps the keys the caller did not send and lets the patch win', () => {
    const stored = { a: 1, b: 2, nested: { keep: true } };
    const merged = mergeRecordData(stored, { b: 9, c: 3 });
    expect(merged).toEqual({ a: 1, b: 9, nested: { keep: true }, c: 3 });
  });

  it('does not mutate either input', () => {
    const stored = { a: 1 };
    const patch = { b: 2 };
    mergeRecordData(stored, patch);
    expect(stored).toEqual({ a: 1 });
    expect(patch).toEqual({ b: 2 });
  });
});

describe('limit normalisation (§T1-D5: default 50, max 100)', () => {
  it('defaults when absent', () => {
    expect(parseListLimit(null)).toBe(DEFAULT_LIST_LIMIT);
    expect(parseListLimit(undefined)).toBe(DEFAULT_LIST_LIMIT);
    expect(parseListLimit('')).toBe(DEFAULT_LIST_LIMIT);
    expect(DEFAULT_LIST_LIMIT).toBe(50);
  });

  it('honours a requested limit and clamps at 100', () => {
    expect(parseListLimit('1')).toBe(1);
    expect(parseListLimit('50')).toBe(50);
    expect(parseListLimit('100')).toBe(MAX_LIST_LIMIT);
    expect(parseListLimit('101')).toBe(MAX_LIST_LIMIT);
    expect(parseListLimit('9999')).toBe(MAX_LIST_LIMIT);
  });

  it('rejects non-numeric and non-positive limits', () => {
    for (const raw of ['0', '-1', 'abc', '1.5', ' 5', '1e3']) {
      expect(() => parseListLimit(raw)).toThrowError(AppError);
    }
  });
});

describe('scope: read either domain, write preview only (§T1-D3)', () => {
  it('a read defaults to preview and may name public', () => {
    expect(parseRecordScope(null)).toBe('preview');
    expect(parseRecordScope('')).toBe('preview');
    expect(parseRecordScope('preview')).toBe('preview');
    expect(parseRecordScope('public')).toBe('public');
  });

  it('a read rejects any third domain', () => {
    for (const raw of ['Preview', 'PUBLIC', 'draft', 'both']) {
      expect(() => parseRecordScope(raw)).toThrowError(AppError);
    }
  });

  it('a workspace write is preview, and asking for public is a 400', () => {
    expect(requireWorkspaceWriteScope(null)).toBe('preview');
    expect(requireWorkspaceWriteScope('')).toBe('preview');
    expect(requireWorkspaceWriteScope('preview')).toBe('preview');

    let thrown: unknown;
    try {
      requireWorkspaceWriteScope('public');
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('BAD_REQUEST');
    // The refusal names the frozen rule instead of silently writing elsewhere.
    expect((thrown as AppError).message).toContain('T1-D3');
  });
});

describe('the write body envelope', () => {
  function bodyRequest(payload: string): Request {
    return new Request('http://127.0.0.1:3000/api/projects/p_1/data/todos', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
  }

  it('reads { data: { … } } and applies the payload rules', async () => {
    await expect(readRecordDataBody(bodyRequest('{"data":{"a":1}}'))).resolves.toEqual({ a: 1 });
  });

  it('rejects a missing, null or non-object data field', async () => {
    for (const payload of ['{}', '{"data":null}', '{"data":[1,2]}', '{"data":"x"}', '[]', '"x"']) {
      await expect(readRecordDataBody(bodyRequest(payload))).rejects.toBeInstanceOf(AppError);
    }
  });

  it('rejects unparsable JSON without throwing a SyntaxError at the caller', async () => {
    await expect(readRecordDataBody(bodyRequest('not json'))).rejects.toBeInstanceOf(AppError);
  });

  it('refuses an oversized body from Content-Length before parsing it', async () => {
    // No body attached: the header alone is what the guard reads.
    const req = new Request('http://127.0.0.1:3000/api/projects/p_1/data/todos', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(1024 * 1024),
      },
    });
    await expect(readRecordDataBody(req)).rejects.toThrowError(/limit for one record write/);
  });

  it('applies the 16 KB rule to the payload inside the envelope', async () => {
    const tooBig = JSON.stringify({ data: payloadOfSerializedSize(MAX_RECORD_DATA_BYTES + 10) });
    await expect(readRecordDataBody(bodyRequest(tooBig))).rejects.toBeInstanceOf(AppError);
  });
});

describe('the frozen ceilings are the ones the contract names', () => {
  it('500 records, 10 collections, 16 KB, 100-per-list', () => {
    expect(MAX_RECORDS_PER_SCOPE).toBe(500);
    expect(MAX_COLLECTIONS_PER_SCOPE).toBe(10);
    expect(MAX_RECORD_DATA_BYTES).toBe(16 * 1024);
    expect(MAX_LIST_LIMIT).toBe(100);
  });
});
