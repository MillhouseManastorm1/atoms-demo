import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import PublicAppView from '@/components/public/PublicAppView';
import { getPublicPageSnapshot } from '@/lib/db/publications';

/**
 * Stage 1.5 §S15-06 — the standalone public page `/p/[slug]` (supplement plan
 * §D5, A2.2).
 *
 * Frozen contract, all of it enforced here or one call below:
 *
 *   - `dynamic = 'force-dynamic'`: every request re-reads `publications`, so
 *     switching the live version is visible on the very next refresh instead of
 *     after a cache window. `Cache-Control: no-store` is attached to the route by
 *     `next.config.ts` (`headers()` for `/p/:slug*`), because an App Router page
 *     cannot write its own response headers;
 *   - only `is_active = true` renders: `getPublicPageSnapshot()` puts the flag in
 *     the WHERE clause and `notFound()` turns a miss into a 404, so a soft
 *     unpublished slug is indistinguishable from one that never existed;
 *   - the files rendered are the LIVE version's snapshot (`live_version_id`), not
 *     the project's current draft;
 *   - nothing workspace-scoped is read or mounted: no cookie is required, no
 *     workspace endpoint is called from this route, and the browser only ever
 *     talks to its own sandboxed frame.
 *
 * `react`'s `cache()` de-duplicates the snapshot query between `generateMetadata`
 * and the page body inside one request, so the tab title costs no extra query.
 */

export const dynamic = 'force-dynamic';
/** Belt and braces next to `force-dynamic`: no segment may be prerendered. */
export const revalidate = 0;

const loadSnapshot = cache(async (slug: string) => getPublicPageSnapshot(slug));

type PageProps = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const snapshot = await loadSnapshot(slug);
  if (!snapshot) return { title: 'Not found · Atoms Demo' };
  return {
    title: `${snapshot.title} · Atoms Demo`,
    description: `A published Atoms Demo app, live version v${snapshot.versionNumber}.`,
  };
}

export default async function PublicPage({ params }: PageProps) {
  const { slug } = await params;
  const snapshot = await loadSnapshot(slug);
  if (!snapshot) notFound();

  return (
    <PublicAppView
      slug={snapshot.slug}
      title={snapshot.title}
      versionNumber={snapshot.versionNumber}
      files={snapshot.files}
    />
  );
}
