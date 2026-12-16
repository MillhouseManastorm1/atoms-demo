import { describe, expect, it } from 'vitest';
import type { BridgeStorageSeed } from '@/lib/preview/bridge';
import {
  PUBLIC_SLUG_RE,
  PUBLIC_STORAGE_PREFIX,
  applyStorageMessage,
  isPublicSlug,
  publicStorageKey,
  readPublicStorageSeed,
  writePublicStorageSeed,
  type SeedStorage,
} from '@/lib/public/storage';

/**
 * §S15-06 storage isolation, pinned as units.
 *
 * The point of these tests is not that `localStorage` works; it is that the
 * public page can only ever reach ONE namespace, one bucket per slug, and that a
 * visitor's state can never travel to the author's preview bucket (or the other
 * way round). The author-side prefix is spelled out here — in the test, not in
 * the shipped module — precisely so the negative assertion is explicit.
 */

/** The authoring workspace's bucket prefix: the public page must never see it. */
const AUTHOR_PREVIEW_PREFIX = 'atoms_preview_storage:';

const SLUG_A = 'A1b2C3d4E5f6G7h8';
const SLUG_B = 'Z9y8X7w6V5u4T3s2';

type RecordingStorage = SeedStorage & {
  reads: string[];
  writes: string[];
  map: Map<string, string>;
};

function recordingStorage(initial: Record<string, string> = {}): RecordingStorage {
  const map = new Map(Object.entries(initial));
  return {
    map,
    reads: [],
    writes: [],
    getItem(key: string) {
      this.reads.push(key);
      return map.has(key) ? (map.get(key) as string) : null;
    },
    setItem(key: string, value: string) {
      this.writes.push(key);
      map.set(key, value);
    },
  };
}

function seedOf(local: Record<string, string> = {}, session: Record<string, string> = {}): BridgeStorageSeed {
  return { local, session };
}

describe('public slug shape', () => {
  it('accepts exactly the 16-character base64url slug the publish API mints', () => {
    for (const slug of [SLUG_A, SLUG_B, 'aaaaaaaaaaaaaaaa', '----------------', '________________']) {
      expect(PUBLIC_SLUG_RE.test(slug)).toBe(true);
      expect(isPublicSlug(slug)).toBe(true);
    }
  });

  it('rejects anything that could name another namespace', () => {
    const rejected: unknown[] = [
      '',
      'short',
      'A1b2C3d4E5f6G7h8x', // 17
      'A1b2C3d4E5f6G7h', // 15
      'A1b2C3d4E5f6G7h:', // colon would split a namespace
      '../../A1b2C3d4E5f6G7h8',
      'atoms_preview_storage', // a namespace name is not a slug
      `${AUTHOR_PREVIEW_PREFIX}x`,
      null,
      undefined,
      42,
      {},
    ];
    for (const value of rejected) {
      expect(isPublicSlug(value)).toBe(false);
    }
  });
});

describe('publicStorageKey', () => {
  it('builds atoms_public_storage:<slug> and nothing else', () => {
    expect(publicStorageKey(SLUG_A)).toBe(`atoms_public_storage:${SLUG_A}`);
    expect(publicStorageKey(SLUG_A).startsWith(PUBLIC_STORAGE_PREFIX)).toBe(true);
  });

  it('refuses to build a key for a malformed slug', () => {
    expect(() => publicStorageKey('not-a-slug')).toThrow(/malformed slug/);
    expect(() => publicStorageKey(`${AUTHOR_PREVIEW_PREFIX}${SLUG_A}`)).toThrow(/malformed slug/);
  });
});

describe('reads and writes never leave the public namespace', () => {
  it('read touches exactly one key, and it is the public key for that slug', () => {
    const storage = recordingStorage();
    readPublicStorageSeed(storage, SLUG_A);
    expect(storage.reads).toEqual([`${PUBLIC_STORAGE_PREFIX}${SLUG_A}`]);
    expect(storage.writes).toEqual([]);
  });

  it('write touches exactly one key, and it is the public key for that slug', () => {
    const storage = recordingStorage();
    writePublicStorageSeed(storage, SLUG_B, seedOf({ 'crewboard.talks.v1': '[]' }));
    expect(storage.writes).toEqual([`${PUBLIC_STORAGE_PREFIX}${SLUG_B}`]);
  });

  it('no key the module ever touches is in the author preview namespace', () => {
    const storage = recordingStorage();
    for (const slug of [SLUG_A, SLUG_B]) {
      readPublicStorageSeed(storage, slug);
      writePublicStorageSeed(storage, slug, seedOf({ a: '1' }, { b: '2' }));
      readPublicStorageSeed(storage, slug);
    }
    const touched = [...storage.reads, ...storage.writes];
    expect(touched.length).toBeGreaterThan(0);
    for (const key of touched) {
      expect(key.startsWith(PUBLIC_STORAGE_PREFIX)).toBe(true);
      expect(key.startsWith(AUTHOR_PREVIEW_PREFIX)).toBe(false);
      expect(PUBLIC_SLUG_RE.test(key.slice(PUBLIC_STORAGE_PREFIX.length))).toBe(true);
    }
  });
});

describe('per-slug isolation', () => {
  it('the seed of one slug is invisible to another slug on the same storage', () => {
    const storage = recordingStorage();
    writePublicStorageSeed(storage, SLUG_A, seedOf({ 'app.state': 'A-only' }));

    const readA = readPublicStorageSeed(storage, SLUG_A);
    const readB = readPublicStorageSeed(storage, SLUG_B);

    expect(readA.local).toEqual({ 'app.state': 'A-only' });
    expect(readB).toEqual(seedOf());
  });

  it('writing one slug leaves the other slug byte-identical', () => {
    const storage = recordingStorage();
    writePublicStorageSeed(storage, SLUG_A, seedOf({ k: 'a' }));
    const before = storage.map.get(`${PUBLIC_STORAGE_PREFIX}${SLUG_B}`);

    writePublicStorageSeed(storage, SLUG_B, seedOf({ k: 'b' }));

    expect(storage.map.get(`${PUBLIC_STORAGE_PREFIX}${SLUG_A}`)).toBe(JSON.stringify(seedOf({ k: 'a' })));
    expect(storage.map.get(`${PUBLIC_STORAGE_PREFIX}${SLUG_B}`)).not.toBe(before);
    expect(readPublicStorageSeed(storage, SLUG_A).local).toEqual({ k: 'a' });
    expect(readPublicStorageSeed(storage, SLUG_B).local).toEqual({ k: 'b' });
  });
});

describe('readPublicStorageSeed resilience', () => {
  it('returns an empty seed on a first visit', () => {
    expect(readPublicStorageSeed(recordingStorage(), SLUG_A)).toEqual(seedOf());
  });

  it('discards a corrupted entry instead of throwing', () => {
    for (const raw of ['not json', '"a string"', 'null', '[]', '42']) {
      const storage = recordingStorage({ [`${PUBLIC_STORAGE_PREFIX}${SLUG_A}`]: raw });
      expect(readPublicStorageSeed(storage, SLUG_A)).toEqual(seedOf());
    }
  });

  it('drops non-string values and keeps the string ones', () => {
    const storage = recordingStorage({
      [`${PUBLIC_STORAGE_PREFIX}${SLUG_A}`]: JSON.stringify({
        local: { keep: 'yes', drop: 7, nested: { a: 1 } },
        session: {},
      }),
    });
    expect(readPublicStorageSeed(storage, SLUG_A)).toEqual(seedOf({ keep: 'yes' }));
  });

  it('survives a storage that throws (private mode / quota)', () => {
    const throwing: SeedStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readPublicStorageSeed(throwing, SLUG_A)).toEqual(seedOf());
    expect(writePublicStorageSeed(throwing, SLUG_A, seedOf({ k: 'v' }))).toBe(false);
  });
});

describe('applyStorageMessage', () => {
  it('applies set / remove / clear to the right bucket without mutating the input', () => {
    const base = seedOf({ a: '1' }, { s: 'x' });

    const set = applyStorageMessage(base, { type: 'storage', token: 't', kind: 'localStorage', op: 'set', key: 'b', value: '2' });
    expect(set.local).toEqual({ a: '1', b: '2' });
    expect(set.session).toEqual({ s: 'x' });

    const removed = applyStorageMessage(set, { type: 'storage', token: 't', kind: 'localStorage', op: 'remove', key: 'a' });
    expect(removed.local).toEqual({ b: '2' });

    const cleared = applyStorageMessage(removed, { type: 'storage', token: 't', kind: 'sessionStorage', op: 'clear' });
    expect(cleared.session).toEqual({});
    expect(cleared.local).toEqual({ b: '2' });

    // Purity: the seed handed in is untouched, so a failed persist is not fatal.
    expect(base).toEqual(seedOf({ a: '1' }, { s: 'x' }));
  });
});
