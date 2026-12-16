import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import {
  PUBLIC_RECORD_SCOPE,
  assertRecordCollection,
  createProjectRecord,
  listProjectRecords,
  parseListLimit,
  readRecordDataBody,
  resolvePublicProjectId,
} from '@/lib/db/records';
import { guardDataWrite } from '@/lib/runtime/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ slug: string; collection: string }> };

/**
 * GET /api/public/publications/[slug]/data/[collection] — the published app's own
 * data, newest first (§T1-D6, public side).
 *
 * The domain is fixed: everything here is `scope = 'public'` (§T1-D3), so a
 * visitor can never read the author's `preview` rows — not by a query parameter,
 * not by a crafted slug. Only an ACTIVE publication resolves; an unpublished slug
 * and a slug that never existed are the same 404 (`resolvePublicProjectId`).
 *
 * Anonymous and read-only, so neither CSRF nor the write window applies — the
 * rate limit of §T1-D6 is a write budget only.
 */
export const GET = handle(async (req: Request, ctx: RouteContext) => {
  const { slug, collection } = await ctx.params;
  assertRecordCollection(collection);
  const limit = parseListLimit(new URL(req.url).searchParams.get('limit'));

  const projectId = await resolvePublicProjectId(slug);
  const records = await listProjectRecords({
    projectId,
    scope: PUBLIC_RECORD_SCOPE,
    collection,
    limit,
  });

  return NextResponse.json(
    { scope: PUBLIC_RECORD_SCOPE, collection, limit, records },
    { headers: NO_STORE },
  );
});

/**
 * POST /api/public/publications/[slug]/data/[collection] — a visitor writes a
 * record into the shared public domain (§T1-D6).
 *
 * Defense order: same-origin CSRF (403) → per-IP window, 60 writes/hour (429) →
 * collection + body validation (400) → active publication (404) → §T1-D5 quotas
 * (409). The scope is `public`, always.
 */
export const POST = handle(async (req: Request, ctx: RouteContext) => {
  guardDataWrite(req);

  const { slug, collection } = await ctx.params;
  assertRecordCollection(collection);
  const data = await readRecordDataBody(req);

  const projectId = await resolvePublicProjectId(slug);
  const record = await createProjectRecord({
    projectId,
    scope: PUBLIC_RECORD_SCOPE,
    collection,
    data,
  });

  return NextResponse.json(
    { scope: PUBLIC_RECORD_SCOPE, collection, record },
    { status: 201, headers: NO_STORE },
  );
});
