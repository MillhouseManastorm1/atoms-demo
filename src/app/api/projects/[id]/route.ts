import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { deleteProject, getProjectDetail } from '@/lib/db/projects';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/projects/:id
 * Project + current version files + messages + version history + the real diff
 * of the current version against the one before it (§3.2).
 *
 * The lookup is always `(id AND workspace_id)`: a project id that belongs to a
 * different workspace is reported as 404 and never leaks its existence.
 */
export const GET = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;
  const detail = await getProjectDetail(workspaceId, id);
  return NextResponse.json(detail, { headers: NO_STORE });
});

/** DELETE /api/projects/:id — workspace-scoped, cascade deletes versions and messages. */
export const DELETE = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;
  await deleteProject(workspaceId, id);
  return NextResponse.json({ deleted: id }, { headers: NO_STORE });
});
