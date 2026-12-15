import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { restoreVersion } from '@/lib/db/projects';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ id: string; versionId: string }> };

/**
 * POST /api/projects/:id/versions/:versionId/restore — append-only restore (v4.1 P1).
 *
 * The snapshot is COPIED into `Version N+1 (source: "restore")` through
 * `appendVersionInTx()`, so the number is allocated under the project row lock by
 * `COALESCE(MAX(number),0)+1`. No existing version is renumbered, rewritten or
 * removed — restoring twice yields N+1 then N+2, never a reused number.
 */
export const POST = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id, versionId } = await ctx.params;
  const restored = await restoreVersion(workspaceId, id, versionId);
  return NextResponse.json(restored, { headers: NO_STORE });
});
