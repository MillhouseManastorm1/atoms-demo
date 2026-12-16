import { describe, expect, it, vi } from 'vitest';

import {
  allocateSlug,
  generateSlug,
  isSlugCollision,
  SLUG_BYTES,
  SLUG_LENGTH,
  SLUG_MAX_ATTEMPTS,
  toPublicationSummary,
} from '../publications';

/**
 * S15-05 — the publish policy, pinned without a database.
 *
 * The end-to-end behaviour (FOR UPDATE transaction, cross-workspace 404, foreign
 * `versionId` 404, soft unpublish, slug reuse) is proven against a real
 * PostgreSQL through the HTTP API in docs/evidence/s15-05-*.log. What these tests
 * protect is the part that is easy to break silently in a refactor: the slug
 * shape, the ≤3 collision policy and its "never retry anything else" rule, and
 * the row → wire mapping.
 */

/** A unique violation as postgres.js raises it. */
function uniqueViolation(constraint = 'publications_slug_unique'): Error {
  return Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
    constraint,
  });
}

function publicationRow(overrides: Partial<Parameters<typeof toPublicationSummary>[0]> = {}) {
  return {
    projectId: 'p_1',
    slug: 'abcdefghijklmnop',
    liveVersionId: 'p_1__v2',
    title: 'Crewboard',
    isActive: true,
    publishedAt: new Date('2026-12-16T00:00:00.000Z'),
    updatedAt: new Date('2026-12-16T01:00:00.000Z'),
    unpublishedAt: null as Date | null,
    ...overrides,
  };
}

describe('S15-05 slug generation', () => {
  it('draws 16 base64url characters from 12 random bytes', () => {
    expect(SLUG_BYTES).toBe(12);
    expect(SLUG_LENGTH).toBe(16);
    for (let i = 0; i < 500; i += 1) {
      const slug = generateSlug();
      expect(slug).toHaveLength(SLUG_LENGTH);
      // base64url alphabet only: no '+', '/', '=' — safe as a path segment.
      expect(slug).toMatch(/^[A-Za-z0-9_-]{16}$/);
    }
  });

  it('does not repeat itself across many draws', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i += 1) seen.add(generateSlug());
    expect(seen.size).toBe(1000);
  });

  it('freezes the contract value of 3 attempts', () => {
    expect(SLUG_MAX_ATTEMPTS).toBe(3);
  });
});

describe('S15-05 unique-violation classification', () => {
  it('treats a slug unique violation as retryable', () => {
    expect(isSlugCollision(uniqueViolation('publications_slug_unique'))).toBe(true);
    expect(isSlugCollision(uniqueViolation())).toBe(true); // unnamed: only slug can collide here
  });

  it('treats a different unique violation as fatal', () => {
    expect(isSlugCollision(uniqueViolation('publications_pkey'))).toBe(false);
  });

  it('ignores everything that is not a 23505', () => {
    expect(isSlugCollision(Object.assign(new Error('fk'), { code: '23503' }))).toBe(false);
    expect(isSlugCollision(new Error('boom'))).toBe(false);
    expect(isSlugCollision(null)).toBe(false);
    expect(isSlugCollision('23505')).toBe(false);
  });
});

describe('S15-05 slug allocation policy', () => {
  it('returns the first slug the database accepts', async () => {
    const reserve = vi.fn(async (slug: string) => ({ slug }));
    const result = await allocateSlug(reserve, () => 'aaaaaaaaaaaaaaaa');
    expect(result).toEqual({ slug: 'aaaaaaaaaaaaaaaa', value: { slug: 'aaaaaaaaaaaaaaaa' }, attempts: 1 });
    expect(reserve).toHaveBeenCalledTimes(1);
  });

  it('retries a collision and succeeds on a later draw', async () => {
    const draws = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'];
    let call = 0;
    const reserve = vi.fn(async (slug: string) => {
      call += 1;
      if (call <= 2) throw uniqueViolation();
      return { slug };
    });
    const result = await allocateSlug(reserve, () => draws[call]);
    expect(result.slug).toBe('cccccccccccccccc');
    expect(result.attempts).toBe(3);
    expect(reserve).toHaveBeenCalledTimes(3);
  });

  it('gives up with CONFLICT after exactly 3 collisions', async () => {
    const reserve = vi.fn(async () => {
      throw uniqueViolation();
    });
    await expect(allocateSlug(reserve, () => 'aaaaaaaaaaaaaaaa')).rejects.toMatchObject({
      name: 'AppError',
      code: 'CONFLICT',
      status: 409,
    });
    expect(reserve).toHaveBeenCalledTimes(SLUG_MAX_ATTEMPTS);
  });

  it('never retries an error that is not a slug collision', async () => {
    const reserve = vi.fn(async () => {
      throw Object.assign(new Error('insert or update violates foreign key constraint'), {
        code: '23503',
      });
    });
    await expect(allocateSlug(reserve)).rejects.toMatchObject({ code: '23503' });
    expect(reserve).toHaveBeenCalledTimes(1);
  });
});

describe('S15-05 publication wire mapping', () => {
  it('maps a live publication with ISO timestamps', () => {
    expect(toPublicationSummary(publicationRow(), 2)).toEqual({
      slug: 'abcdefghijklmnop',
      liveVersionId: 'p_1__v2',
      liveVersionNumber: 2,
      isActive: true,
      publishedAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T01:00:00.000Z',
      unpublishedAt: null,
    });
  });

  it('keeps a soft-unpublished publication visible, with unpublishedAt set', () => {
    const mapped = toPublicationSummary(
      publicationRow({
        isActive: false,
        unpublishedAt: new Date('2026-12-16T02:00:00.000Z'),
      }),
      7,
    );
    expect(mapped.isActive).toBe(false);
    expect(mapped.unpublishedAt).toBe('2026-12-16T02:00:00.000Z');
    expect(mapped.liveVersionNumber).toBe(7);
    // The slug survives an unpublish — that is what makes the link reusable.
    expect(mapped.slug).toBe('abcdefghijklmnop');
  });

  it('accepts a string timestamp coming back from the driver', () => {
    const mapped = toPublicationSummary(
      publicationRow({ publishedAt: '2026-12-16T00:00:00.000Z' as unknown as Date }),
      1,
    );
    expect(mapped.publishedAt).toBe('2026-12-16T00:00:00.000Z');
  });
});
