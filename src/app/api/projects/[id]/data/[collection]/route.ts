import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import {
  assertProjectInWorkspace,
  assertRecordCollection,
  clearProjectCollection,
  createProjectRecord,
  listProjectRecords,
  parseListLimit,
  parseRecordScope,
  readRecordDataBody,
  requireWorkspaceWriteScope,
} from '@/lib/db/records';
import { guardDataWrite } from '@/lib/runtime/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ id: string; collection: string }> };

/**
 * GET /api/projects/:id/data/[collection] — one collection, newest first
 * (§T1-D6, workspace side).
 *
 * `?scope=preview|public` picks the domain (default `preview`): the workbench
 * `Data` panel can inspect both, and each read is pinned to exactly one of them
 * (§T1-D3). `?limit=` is clamped to `MAX_LIST_LIMIT = 100` and defaults to 50
 * (§T1-D5); the effective value is echoed back in the body.
 */
export const GET = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id, collection } = await ctx.params;
  assertRecordCollection(collection);

  const url = new URL(req.url);
  const scope = parseRecordScope(url.searchParams.get('scope'));
  const limit = parseListLimit(url.searchParams.get('limit'));

  await assertProjectInWorkspace(workspaceId, id);
  const records = await listProjectRecords({ projectId: id, scope, collection, limit });

  return NextResponse.json({ scope, collection, limit, records }, { headers: NO_STORE });
});

/**
 * POST /api/projects/:id/data/[collection] — append one record (§T1-D6).
 *
 * The write always lands in `scope = 'preview'` (§T1-D3): the workspace data API
 * is the author's debugging channel, and asking it to write `public` is refused
 * with 400 rather than silently served from the other domain.
 *
 * Order of defense (§T1-D6): same-origin CSRF (403) → per-IP window (429) →
 * workspace session (401) → collection/body validation (400) → ownership (404) →
 * §T1-D5 quotas inside the transaction (409).
 */
export const POST = handle(async (req: Request, ctx: RouteContext) => {
  guardDataWrite(req);

  const workspaceId = await requireWorkspaceId(req);
  const { id, collection } = await ctx.params;
  assertRecordCollection(collection);
  const scope = requireWorkspaceWriteScope(new URL(req.url).searchParams.get('scope'));
  const data = await readRecordDataBody(req);

  await assertProjectInWorkspace(workspaceId, id);
  const record = await createProjectRecord({
    projectId: id,
    scope,
    collection,
    data,
    workspaceId,
  });

  return NextResponse.json({ scope, collection, record }, { status: 201, headers: NO_STORE });
});

/**
 * DELETE /api/projects/:id/data/[collection] — empty one collection (§T1-D3).
 *
 * The one-call counterpart of "clear the test data" in the workbench `Data`
 * panel: it deletes every `preview` record of the named collection of THIS
 * project and nothing else (the predicate is `(project_id, scope, collection)`).
 * Idempotent — clearing an empty collection answers `{ deleted: 0 }`.
 */
export const DELETE = handle(async (req: Request, ctx: RouteContext) => {
  guardDataWrite(req);

  const workspaceId = await requireWorkspaceId(req);
  const { id, collection } = await ctx.params;
  assertRecordCollection(collection);
  const scope = requireWorkspaceWriteScope(new URL(req.url).searchParams.get('scope'));

  await assertProjectInWorkspace(workspaceId, id);
  const deleted = await clearProjectCollection({ projectId: id, scope, collection });

  return NextResponse.json({ scope, collection, deleted }, { headers: NO_STORE });
});
