import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import {
  PUBLIC_RECORD_SCOPE,
  assertRecordCollection,
  assertRecordId,
  deleteProjectRecord,
  readRecordDataBody,
  resolvePublicProjectId,
  updateProjectRecord,
} from '@/lib/db/records';
import { guardDataWrite } from '@/lib/runtime/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ slug: string; collection: string; recordId: string }> };

/**
 * PATCH /api/public/publications/[slug]/data/[collection]/[recordId] — a visitor
 * updates one record of the shared public domain (§T1-D6).
 *
 * The lookup carries the full `(id, collection, slug → project, scope='public')`
 * tuple, so a record id from another app, another collection or the author's
 * `preview` domain is a 404 and never a write. §T1-D3 is not a filter here, it is
 * the only domain this API can address.
 *
 * Defense order: CSRF (403) → rate limit (429) → validation (400) → active
 * publication (404) → record (404).
 */
export const PATCH = handle(async (req: Request, ctx: RouteContext) => {
  guardDataWrite(req);

  const { slug, collection, recordId } = await ctx.params;
  assertRecordCollection(collection);
  assertRecordId(recordId);
  const patch = await readRecordDataBody(req);

  const projectId = await resolvePublicProjectId(slug);
  const record = await updateProjectRecord({
    projectId,
    scope: PUBLIC_RECORD_SCOPE,
    collection,
    recordId,
    patch,
  });

  return NextResponse.json(
    { scope: PUBLIC_RECORD_SCOPE, collection, record },
    { headers: NO_STORE },
  );
});

/**
 * DELETE /api/public/publications/[slug]/data/[collection]/[recordId] — a visitor
 * deletes one record of the shared public domain (§T1-D6).
 *
 * Same key predicate as PATCH, same 404 semantics, and the same confirmation
 * payload the sandboxed `window.atomsDb.remove()` resolves with once the bridge
 * folds it into a `db.response`.
 */
export const DELETE = handle(async (req: Request, ctx: RouteContext) => {
  guardDataWrite(req);

  const { slug, collection, recordId } = await ctx.params;
  assertRecordCollection(collection);
  assertRecordId(recordId);

  const projectId = await resolvePublicProjectId(slug);
  const deleted = await deleteProjectRecord({
    projectId,
    scope: PUBLIC_RECORD_SCOPE,
    collection,
    recordId,
  });

  return NextResponse.json({ scope: PUBLIC_RECORD_SCOPE, deleted }, { headers: NO_STORE });
});
