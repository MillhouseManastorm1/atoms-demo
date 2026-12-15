import { describe, expect, it } from 'vitest';
import { computeErrorSignature } from '../types';

/**
 * The §7.2-6 circuit is keyed on `(projectId, errorSignature)`, so the signature
 * has to be stable across the things that legitimately change between two
 * attempts of the same error — otherwise the breaker never opens.
 */

describe('computeErrorSignature', () => {
  it('is stable across line / column drift of the same error', () => {
    const base = { message: "Cannot read properties of null (reading 'addEventListener')" };
    const first = computeErrorSignature({ ...base, source: 'about:srcdoc', line: 17, column: 3 });
    const second = computeErrorSignature({ ...base, source: 'about:srcdoc', line: 42, column: 9 });
    expect(first).toBe(second);
  });

  it('is stable when the message carries counts, addresses or casing', () => {
    const a = computeErrorSignature({ message: 'Failed at object 0xdeadbeef after 3 retries' });
    const b = computeErrorSignature({ message: 'FAILED AT OBJECT 0x1234 after 12 retries' });
    expect(a).toBe(b);
  });

  it('separates genuinely different errors', () => {
    const a = computeErrorSignature({ message: "Cannot read properties of null (reading 'a')" });
    const b = computeErrorSignature({ message: "Cannot read properties of null (reading 'b')" });
    expect(a).not.toBe(b);
  });
});
