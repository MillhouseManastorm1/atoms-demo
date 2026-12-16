import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { publishProject, unpublishProject } from '@/lib/db/publications';
import { AppError } from '@/lib/errors';
import type { PublishResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Stage 1.5 §S15-05 — the publish endpoint pair for one project.
 *
 * Both handlers are workspace-scoped through the cookie only: a project id from
 * another workspace is a 404 and never leaks its existence.
 */
const PublishSchema = z.object({
  /**
   * Optional. Omitted → publish the project's `current_version_id`. A missing or
   * empty/non-string value is a 400 here, before any transaction starts; a
   * well-formed id that does not belong to THIS project is a 404 from
   * `publishProject()`.
   */
  versionId: z.string().min(1).max(200).optional(),
});

/**
 * POST /api/projects/:id/publish — publish, or move the live version pointer.
 *
 * Runs in one `FOR UPDATE` transaction: ownership check, target-version check and
 * the `live_version_id` switch commit together. Re-publishing an existing
 * publication reuses its slug verbatim and flips `is_active` back to true, so a
 * link shared before an unpublish works again.
 */
export const POST = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;

  // An EMPTY body is a valid "publish the current version" request; a body that
  // is present but not JSON is a client bug and must not silently degrade into
  // "publish the current version".
  const rawText = await req.text().catch(() => '');
  let rawBody: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      throw new AppError('BAD_REQUEST', 'invalid request body: not valid JSON', 400);
    }
  }
  const parsed = PublishSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError('BAD_REQUEST', 'invalid request body', 400, parsed.error.flatten());
  }

  const publication = await publishProject(workspaceId, id, parsed.data);
  const body: PublishResponse = { publication };
  return NextResponse.json(body, { headers: NO_STORE });
});

/**
 * DELETE /api/projects/:id/publish — soft unpublish.
 *
 * The row and its slug survive (`is_active = false`), so `/p/[slug]` 404s while
 * the next publish restores the very same public URL.
 */
export const DELETE = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;
  const publication = await unpublishProject(workspaceId, id);
  const body: PublishResponse = { publication };
  return NextResponse.json(body, { headers: NO_STORE });
});
