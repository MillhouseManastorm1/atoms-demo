import type { BridgeStorageSeed } from '@/lib/preview/bridge';
import type { BridgeMessage } from '@/lib/preview/bridge-guard';

/**
 * Stage 1.5 §S15-06 — the public page's own storage namespace.
 *
 * Frozen rule (supplement plan §D5): the public page carries the iframe Bridge's
 * storage messages, but its durable state lives under
 * `atoms_public_storage:<slug>` and **never** under the author's workspace
 * preview bucket (a different namespace, owned by `PreviewPane`). A visitor must
 * not be able to see, seed or overwrite what the author saw in the workspace
 * preview, and two published apps (two slugs) must not share a bucket.
 *
 * Two structural choices make that rule hard to break by accident:
 *
 *   1. `publicStorageKey()` is the ONLY place a storage key is ever assembled.
 *      It builds `atoms_public_storage:` + a slug that already passed
 *      `PUBLIC_SLUG_RE`, so the result cannot name another namespace — a slug can
 *      only contain `[A-Za-z0-9_-]`, never `:` or `/`.
 *   2. Every read and write goes through `readPublicStorageSeed` /
 *      `writePublicStorageSeed`, which take the slug (not a key), so a caller
 *      cannot hand in a hand-written key from somewhere else.
 *
 * The deny rule is therefore encoded in the shape of the module rather than in a
 * runtime `if`, which is why the preview prefix does not appear anywhere in this
 * file: nothing here is able to reach it.
 */

export const PUBLIC_STORAGE_PREFIX = 'atoms_public_storage:';

/** A public slug is `randomBytes(12).toString('base64url')`: 16 URL-safe chars. */
export const PUBLIC_SLUG_RE = /^[A-Za-z0-9_-]{16}$/;

export function isPublicSlug(value: unknown): value is string {
  return typeof value === 'string' && PUBLIC_SLUG_RE.test(value);
}

export function emptyPublicStorageSeed(): BridgeStorageSeed {
  return { local: {}, session: {} };
}

/**
 * The one key builder. Throws on anything that is not a well-formed slug, so a
 * crafted route segment (`../../x`, `%3A`, a 40-char id) fails loudly here
 * instead of quietly reading a neighbouring bucket.
 */
export function publicStorageKey(slug: string): string {
  if (!isPublicSlug(slug)) {
    throw new Error('public storage: refusing to build a key for a malformed slug');
  }
  return `${PUBLIC_STORAGE_PREFIX}${slug}`;
}

/** Minimal structural storage surface: `window.localStorage` satisfies it. */
export type SeedStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function normaliseBucket(value: unknown): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const bucket: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string') bucket[key] = raw;
  }
  return bucket;
}

/**
 * The seed to hand the sandbox for this slug: `{}` on a first visit, on a
 * malformed/corrupted entry, or when storage itself throws (private mode).
 */
export function readPublicStorageSeed(storage: SeedStorage, slug: string): BridgeStorageSeed {
  const key = publicStorageKey(slug);
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return emptyPublicStorageSeed();
  }
  if (!raw) return emptyPublicStorageSeed();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed === null || typeof parsed !== 'object') return emptyPublicStorageSeed();
    return {
      local: normaliseBucket(parsed.local),
      session: normaliseBucket(parsed.session),
    };
  } catch {
    return emptyPublicStorageSeed();
  }
}

/** Persist the whole seed. A quota/privacy failure must not break the page. */
export function writePublicStorageSeed(
  storage: SeedStorage,
  slug: string,
  seed: BridgeStorageSeed,
): boolean {
  const key = publicStorageKey(slug);
  try {
    storage.setItem(key, JSON.stringify({ local: seed.local, session: seed.session }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Fold one Bridge `storage` message into a seed. Pure: returns a new object and
 * leaves the input untouched, so the caller can persist the result and keep
 * using the previous one if the write fails.
 */
export function applyStorageMessage(
  seed: BridgeStorageSeed,
  message: Extract<BridgeMessage, { type: 'storage' }>,
): BridgeStorageSeed {
  const next: BridgeStorageSeed = { local: { ...seed.local }, session: { ...seed.session } };
  const bucket = message.kind === 'localStorage' ? next.local : next.session;
  if (message.op === 'set' && message.key !== undefined) {
    bucket[message.key] = message.value ?? '';
  } else if (message.op === 'remove' && message.key !== undefined) {
    delete bucket[message.key];
  } else if (message.op === 'clear') {
    for (const key of Object.keys(bucket)) delete bucket[key];
  }
  return next;
}
