import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import {
  assertProjectInWorkspace,
  getRecordsOverview,
  parseRecordScope,
} from '@/lib/db/records';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/projects/:id/data — the collection overview of one data domain
 * (§T1-D6, workspace side).
 *
 * `scope` selects which domain is described: `preview` (default) is the data the
 * author's own preview writes, `public` is the data the published `/p/[slug]`
 * writes (§T1-D3). Both are readable from the workbench — the `Data` panel shows
 * them side by side — but neither can see the other's rows, because every
 * predicate in `records.ts` carries the scope.
 *
 * The response is the per-collection census (`count`, `latestAt`), the total, and
 * the §T1-D5 ceilings the UI renders as "n/500", "c/10". Records themselves are
 * served by `GET …/data/[collection]`, one collection at a time.
 *
 * A project id from another workspace is a 404 (`assertProjectInWorkspace`),
 * before any record is read.
 */
export const GET = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;
  const scope = parseRecordScope(new URL(req.url).searchParams.get('scope'));

  await assertProjectInWorkspace(workspaceId, id);
  const overview = await getRecordsOverview({ projectId: id, scope });

  return NextResponse.json(overview, { headers: NO_STORE });
});
