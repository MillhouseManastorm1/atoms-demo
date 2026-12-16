import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import {
  assertProjectInWorkspace,
  assertRecordCollection,
  assertRecordId,
  deleteProjectRecord,
  readRecordDataBody,
  requireWorkspaceWriteScope,
  updateProjectRecord,
} from '@/lib/db/records';
import { guardDataWrite } from '@/lib/runtime/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ id: string; collection: string; recordId: string }> };

/**
 * PATCH /api/projects/:id/data/[collection]/[recordId] — update one record
 * (§T1-D6, workspace side).
 *
 * The record is addressed by the full `(id, collection, scope)` tuple, so an id
 * that belongs to another project, another collection or the other data domain is
 * a plain 404 — a record id alone is never enough to reach a row. The write is
 * pinned to `scope = 'preview'` (§T1-D3) and is a shallow merge with the stored
 * document; the 16 KB ceiling is re-checked on the merged result (§T1-D5).
 *
 * Same defense order as POST: CSRF (403) → rate limit (429) → session (401) →
 * validation (400) → ownership (404) → row lookup (404).
 */
export const PATCH = handle(async (req: Request, ctx: RouteContext) => {
  guardDataWrite(req);

  const workspaceId = await requireWorkspaceId(req);
  const { id, collection, recordId } = await ctx.params;
  assertRecordCollection(collection);
  assertRecordId(recordId);
  const scope = requireWorkspaceWriteScope(new URL(req.url).searchParams.get('scope'));
  const patch = await readRecordDataBody(req);

  await assertProjectInWorkspace(workspaceId, id);
  const record = await updateProjectRecord({
    projectId: id,
    scope,
    collection,
    recordId,
    patch,
    workspaceId,
  });

  return NextResponse.json({ scope, collection, record }, { headers: NO_STORE });
});

/**
 * DELETE /api/projects/:id/data/[collection]/[recordId] — delete one record
 * (§T1-D6, workspace side), pinned to `scope = 'preview'` (§T1-D3).
 *
 * The response is the server's confirmation for the deleted id: the frozen
 * `window.atomsDb.remove(collection, id)` contract resolves with exactly this
 * payload once the bridge (T1-04) folds it back into a `db.response`.
 */
export const DELETE = handle(async (req: Request, ctx: RouteContext) => {
  guardDataWrite(req);

  const workspaceId = await requireWorkspaceId(req);
  const { id, collection, recordId } = await ctx.params;
  assertRecordCollection(collection);
  assertRecordId(recordId);
  const scope = requireWorkspaceWriteScope(new URL(req.url).searchParams.get('scope'));

  await assertProjectInWorkspace(workspaceId, id);
  const deleted = await deleteProjectRecord({ projectId: id, scope, collection, recordId });

  return NextResponse.json({ scope, deleted }, { headers: NO_STORE });
});
