import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { deleteProject, getProjectDetail, setProjectMode } from '@/lib/db/projects';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/projects/:id
 * Project + current version files + messages + version history + the real diff
 * of the current version against the one before it (§3.2), plus the §S15-05
 * `publication` field (`{ slug, liveVersionId, liveVersionNumber, isActive,
 * publishedAt, updatedAt, unpublishedAt } | null`) that the Workbench Publish
 * popover renders from.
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

const PatchProjectSchema = z.object({
  mode: z.enum(['engineer', 'team']),
});

/**
 * PATCH /api/projects/:id — change the execution mode (QA P0#3).
 *
 * Engineer and Team are stored on the project and read by `POST /runs`, so this is
 * what keeps the header badge and the next run in agreement. Returns the refreshed
 * detail, i.e. exactly what `GET /api/projects/:id` would.
 */
export const PATCH = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;
  const rawBody = await req.json().catch(() => undefined);
  const parsed = PatchProjectSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw new AppError('BAD_REQUEST', 'invalid request body', 400, parsed.error.flatten());
  }
  await setProjectMode(workspaceId, id, parsed.data.mode);
  const detail = await getProjectDetail(workspaceId, id);
  return NextResponse.json(detail, { headers: NO_STORE });
});
